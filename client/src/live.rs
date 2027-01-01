//! What the referee drives with today: circuit, physics and the solid things beside the road, fetched at every start and
//! kept for a start without a connection. A lap only counts when it was driven with exactly these bytes.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{bail, Context, Result};

use crate::laplog::fnv1a64;

pub const SERVER: &str = "https://sttr-referee.ericrolph.workers.dev";

pub struct Files {
    pub track: Vec<u8>,
    /// Packed 48-byte records, `None` when the server does not offer them.
    pub world: Option<Vec<u8>>,
    pub sim: PathBuf,
    /// False when the server could not be reached and these are the files of the last start.
    pub fresh: bool,
}

/// `https://host` → `wss://host/api/submit`
pub fn submit_url(server: &str) -> String {
    let base = server.trim_end_matches('/');
    let ws = match base.split_once("://") {
        Some(("http", host)) => format!("ws://{host}"),
        Some((_, host)) => format!("wss://{host}"),
        None => format!("wss://{base}"),
    };
    format!("{ws}/api/submit")
}

fn hash(bytes: &[u8]) -> String {
    format!("{:016x}", fnv1a64(bytes))
}

/// A whole file or the old one: never half of a new one.
fn keep(path: &Path, bytes: &[u8]) -> Result<()> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(());
    }
    let part = path.with_extension(format!("{}.part", std::process::id()));
    fs::write(&part, bytes).with_context(|| format!("writing '{}'", part.display()))?;
    fs::rename(&part, path).with_context(|| format!("writing '{}'", path.display()))
}

/// The file at `url`, checked against the hash the server names in `header`.
fn get(client: &reqwest::blocking::Client, url: &str, header: &str) -> Result<Vec<u8>> {
    let resp = client.get(url).send().with_context(|| format!("GET {url}"))?.error_for_status()?;
    let named = resp.headers().get(header).and_then(|v| v.to_str().ok()).map(str::to_owned);
    let bytes = resp.bytes().with_context(|| format!("reading {url}"))?.to_vec();
    match named {
        Some(named) if named.eq_ignore_ascii_case(&hash(&bytes)) => Ok(bytes),
        Some(named) => bail!("{url} arrived damaged: {} instead of {named}", hash(&bytes)),
        None => bail!("{url} names no {header}"),
    }
}

fn download(server: &str) -> Result<(Vec<u8>, Vec<u8>, Option<Vec<u8>>)> {
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()?;
    let track = get(&client, &format!("{server}/api/track/current"), "x-track-hash")?;
    let sim = get(&client, &format!("{server}/api/sim/current"), "x-sim-hash")?;
    let url = format!("{server}/native/{}.world", hash(&track));
    let resp = client.get(&url).send().with_context(|| format!("GET {url}"))?;
    let world = if resp.status().is_success() {
        Some(resp.bytes()?.to_vec())
    } else {
        eprintln!("the server has no list of solid objects for this circuit ({})", resp.status());
        None
    };
    Ok((track, sim, world))
}

pub fn fetch(server: &str) -> Result<Files> {
    let dirs = directories::ProjectDirs::from("", "", "sttr-client").context("could not determine the cache folder")?;
    let server = server.trim_end_matches('/');
    let folder = dirs.cache_dir().join(hash(server.as_bytes())); // one for each server
    fetch_into(server, &folder)
}

fn fetch_into(server: &str, folder: &Path) -> Result<Files> {
    let (track_at, sim_at, world_at) = (folder.join("track.bin"), folder.join("sim.wasm"), folder.join("track.world"));
    println!("fetching circuit and physics from {server} …");
    match download(server) {
        Ok((track, sim, world)) => {
            fs::create_dir_all(folder).with_context(|| format!("creating '{}'", folder.display()))?;
            keep(&sim_at, &sim)?;
            keep(&track_at, &track)?;
            match &world {
                Some(world) => keep(&world_at, world)?,
                None => drop(fs::remove_file(&world_at)),
            }
            Ok(Files { track, world, sim: sim_at, fresh: true })
        }
        Err(error) => {
            let track = match fs::read(&track_at) {
                Ok(track) if sim_at.exists() => track,
                _ => return Err(error.context("no connection to the server, and no circuit from an earlier start")),
            };
            eprintln!("{error:#}\nusing the circuit of the last start");
            Ok(Files { track, world: fs::read(&world_at).ok(), sim: sim_at, fresh: false })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn submits_to_the_server_the_circuit_came_from() {
        assert_eq!(submit_url("https://a.example/"), "wss://a.example/api/submit");
        assert_eq!(submit_url("http://127.0.0.1:8787"), "ws://127.0.0.1:8787/api/submit");
    }

    /// Answers `n` requests, each with its own connection, and is gone.
    fn serve(n: usize, damaged: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for _ in 0..n {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 2048];
                let len = s.read(&mut buf).unwrap();
                let ask = String::from_utf8_lossy(&buf[..len]).to_string();
                let (body, header): (&[u8], &str) = if ask.contains("/api/track/") {
                    (b"track", "x-track-hash")
                } else if ask.contains("/api/sim/") {
                    (b"sim", "x-sim-hash")
                } else {
                    assert!(ask.contains(&format!("/native/{}.world", hash(b"track"))));
                    (b"world", "x-none")
                };
                let named = if damaged { "0".repeat(16) } else { hash(body) };
                write!(s, "HTTP/1.1 200 OK\r\n{header}: {named}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).unwrap();
                s.write_all(body).unwrap();
            }
        });
        address
    }

    #[test]
    fn keeps_the_last_files_for_a_start_without_a_connection() {
        let folder = std::env::temp_dir().join(format!("sttr-live-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let gone = "http://127.0.0.1:1"; // nothing listens there
        assert!(fetch_into(gone, &folder).is_err());
        let now = fetch_into(&serve(3, false), &folder).unwrap();
        assert!(now.fresh);
        assert_eq!((now.track.as_slice(), now.world.as_deref()), (&b"track"[..], Some(&b"world"[..])));
        let later = fetch_into(gone, &folder).unwrap();
        assert!(!later.fresh);
        assert_eq!((later.track, later.world, fs::read(later.sim).unwrap()), (now.track, now.world, b"sim".to_vec()));
        // A file that does not match its hash replaces nothing
        assert!(!fetch_into(&serve(1, true), &folder).unwrap().fresh);
        fs::remove_dir_all(&folder).unwrap();
    }
}

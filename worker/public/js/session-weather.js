// The track, tyre simulation and event key are all created at boot. Change
// weather by reloading the same circuit, never by changing its lighting alone.
export function weatherPage(params) {
  const page = params.get("page");
  if (page === "race" || page === "trial" || page === "practice") return page;
  return params.get("surface") === "wet" ? "practice" : null; // original wet practice links
}

export function weatherLink(href, page, rain) {
  const url = new URL(href);
  if (rain) url.searchParams.set("surface", "wet");
  else url.searchParams.delete("surface");
  url.searchParams.set("page", page);
  return url;
}

export function weatherChoice({ wet, race, rankSelected, board }) {
  const reason = board ? "Choose Time trial or Race to change the weather."
    : !race && rankSelected ? "Ranked laps are dry. Turn Ranked off to choose rain." : "";
  const action = wet ? "Switch to dry for Ranked, season points and Online."
    : "Switch to rain with less grip. Wet runs are unranked and earn no season points.";
  return { reason, label: wet ? "Wet" : reason && !board ? "Dry only" : "Dry",
    title: reason || action + " Reloads the circuit and disarms force feedback." };
}

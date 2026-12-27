const f = x => Number(x.toFixed(4)).toString();
const signed = v => (v > 0 ? "+" : "") + f(v);
const interval = r => f(r.low) + "–" + f(r.high) + " (" + r.n + ")";
const change = r => signed(r.vsAccepted) + " / " + signed(r.vsOriginal);

export function report(run) {
  const { comparison, sample, edition } = run;
  const lines = [
    "### Apex physics • rf2-v" + edition + " • " + comparison.result,
    "",
    "Apex `" + sample.revision + "` · kernel `" + sample.kernel + "`  ",
    "Library `" + run.library + "` · verifier `" + run.verifier + "`  ",
    "Original `" + run.baseline + "` · last accepted `" + run.priorAccepted + "`  ",
    "Disposition **" + run.disposition + "**. Each Apex run repeats three times at 400 Hz.",
    "",
  ];
  if (run.auditVerifier) lines.push("Rechecked by `" + run.auditVerifier + "`. The original verifier is pinned above.", "");
  if (comparison.result === "pending") {
    lines.push("**Calibration pending.** Only the Apex controller, measurements, repeatability and library format were checked. " +
      "There is no matched rFactor 2 target. The raised road is a synthetic test.", "",
      "| Apex only | Speed (km/h) | Gear | Yaw (deg/s) | Left (g) | Brake (m) | Brake (s) | Rim peak (Nm) | Compression rise (mm) |",
      "|---|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const r of sample.cases) {
      const v = r.value;
      lines.push("| " + [r.id, f(r.entryKmh), r.gear, v.yawMeanDegS, v.leftMeanG, v.distanceM, v.timeS,
        v.ffbPeakAbsNm, v.compressionRiseMm].map(x => typeof x === "number" ? f(x) : x ?? "—").join(" | ") + " |");
    }
  } else {
    lines.push("Compare manoeuvre responses only. The historic FISI 2012 and Apex have different chassis, tyres and powertrains.",
      "Error is candidate minus median. Positive gain means a smaller absolute error. Gains are relative to the last accepted run and the original, in that order.",
      "", "#### Repeated gaps to investigate",
      comparison.ranked.length ? comparison.ranked.map(([id, name], i) => (i + 1) + ". " + id + " " + name).join("\n") :
        "None exceeds uncertainty in the same direction at both sites.");
    for (const [key, title] of [["development", "Portland"], ["holdout", "Zandvoort holdout"]]) {
      lines.push("", "#### " + title, "",
        "| Case | Response | Unit | rF2 range (n) | Median ± noise | Original | Accepted | Candidate | Error | Gain vs last / original | Both tracks |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|");
      for (const p of comparison.pairs) {
        const t = p[key];
        lines.push("| " + [p.id, p.system + " / " + p.name, p.unit, interval(t), f(t.mid) + " ± " + f(t.noise),
          f(p.start), f(p.prior), f(p.value), signed(t.error), change(t), p.outcome].join(" | ") + " |");
      }
    }
    lines.push("", "#### Entry and late speeds", "",
      "Both reference tracks and all three Apex results must have comparable speeds. A mismatch is excluded from promotion. Each car keeps its own selected gear throughout the manoeuvre.",
      "", "| Case | Source | Gear | Entry RPM | End km/h | Last 0.5 s km/h | At lateral peak km/h | Front / rear travel difference (mm) | Pitch travel (mm) |",
      "|---|---|---:|---:|---:|---:|---:|---:|---:|");
    const range = x => Array.isArray(x) ? x.map(f).join("–") : x == null ? "—" : f(x);
    for (const row of comparison.conditions) {
      const describe = (title, values) => {
        const o = values.reference ?? values;
        lines.push("| " + [row.id, title, values.gear, range(values.rpm), range(o.endKmh), range(o.meanKmh),
          range(o.peakSpeedKmh), range(o.frontRollMm) + " / " + range(o.rearRollMm), range(o.pitchMm)].join(" | ") + " |");
      };
      describe("Portland", row.development);
      describe("Zandvoort", row.holdout);
      describe("Apex candidate", row.development.apex[2]);
    }
    const stops = comparison.conditions.filter(r => r.development.brakeLimits);
    if (stops.length) {
      lines.push("", "#### Brake preparation", "",
        "Each reference trial starts a new approach. The four rotor temperatures must each stay within a 10 °C band across both circuits. " +
        "Apex starts from its own initial state. Rotor temperatures, brake bias, pedal maps, mass and tyres can differ between cars. " +
        "Treat distances as a response to the input, never as a target for peak braking.",
        "", "| Case | Track | FL °C | FR °C | RL °C | RR °C | Filtered throttle peaks (fraction) |",
        "|---|---|---:|---:|---:|---:|---:|");
      for (const { id, development, holdout } of stops) {
        for (const [track, source] of [["Portland", development], ["Zandvoort", holdout]]) {
          lines.push("| " + [id, track, ...source.rotorC.map(range), range(source.filteredThrottleMax01)].join(" | ") + " |");
        }
      }
      lines.push("", "#### Brake input at the entry speed crossing", "",
        "Lead starts at pedal onset. The integral covers the next 200 ms from the crossing. " +
        "Every trial must match all three Apex runs within the listed absolute differences. " +
        "This tests pedal timing and demand only. Wheel torque can still differ.",
        "", "| Case | Source | Lead (s) | Pedal fraction | Integral (fraction·s) |",
        "|---|---|---:|---:|---:|");
      for (const { id, development: d, holdout: h } of stops) {
        const show = (label, o) => lines.push("| " + [id, label, range(o.brakeLeadS),
          range(o.brakeAtEntry01), range(o.brakeIntegral200msS)].join(" | ") + " |");
        show("Portland", d.reference);
        show("Zandvoort", h.reference);
        ["Original", "Accepted", "Candidate"].forEach((label, i) => show(label, d.apex[i]));
        show("Allowed difference", d.brakeLimits);
      }
    }
    lines.push("", "#### Excluded from scoring", "");
    const exclusions = new Map();
    for (const { name, reason, id } of comparison.excluded) {
      const label = name + " (" + reason + ")";
      if (!exclusions.has(label)) exclusions.set(label, []);
      exclusions.get(label).push(id);
    }
    for (const [label, ids] of exclusions) lines.push("- " + label + " · " + ids.join(", "));
  }
  lines.push("", "Shaft torque, rim torque and normalised device commands are separate signals. " +
    "Apex tyre load, suspension and vertical peaks need a matching surface and sampling rate for comparison.", "");
  return lines.join("\n");
}

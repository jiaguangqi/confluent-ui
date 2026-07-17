function lines(value) {
  return String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function parseOsdeployImportCheck(result) {
  const stdout = String(result.stdout || "").trim();
  const stderr = String(result.stderr || "").trim();
  const output = [stdout, stderr].filter(Boolean).join("\n");
  const errors = lines(output)
    .filter((line) => /^Error:/i.test(line))
    .map((line) => line.replace(/^Error:\s*/i, ""));

  return {
    ok: result.status === 0 && errors.length === 0,
    output,
    errors,
    targetDirectory: output.match(/Detected target directory:\s*(.+)/i)?.[1]?.trim() || "",
    detectedDistribution: output.match(/Detected distribution name:\s*(.+)/i)?.[1]?.trim() || "",
    detectedCategory: output.match(/Detected OS category:\s*(.+)/i)?.[1]?.trim() || ""
  };
}

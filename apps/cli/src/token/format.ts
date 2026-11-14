/** DB에서 온 문자열은 출력 전에 제어 문자(ESC 포함)를 `?`로 바꾼다(터미널 이스케이프 주입 방지). */
export function sanitizeText(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const control = code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    result += control ? "?" : char;
  }
  return result;
}

/** `in 12d`, `in 5h`, `expired 3d ago` 같은 상대 표기. diff <= 0이면 만료(상태 판정 `expires <= now`와 같은 경계)다. */
export function relativeTime(target: Date, now: Date): string {
  const diff = target.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const day = 86_400_000;
  const hour = 3_600_000;
  const minute = 60_000;
  const text =
    abs >= day
      ? `${Math.floor(abs / day)}d`
      : abs >= hour
        ? `${Math.floor(abs / hour)}h`
        : abs >= minute
          ? `${Math.floor(abs / minute)}m`
          : "<1m";
  return diff > 0 ? `in ${text}` : `expired ${text} ago`;
}

export function renderTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(header), ...rows.map(line)].join("\n");
}

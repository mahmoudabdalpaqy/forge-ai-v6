// @ts-check
// Forge V6 P4 slice 9 - the measurement harness, as a STUB. It runs the plumbing of a multi-role measurement and records
// what happened; it does NOT measure quality. Every result it produces carries that label, and it produces no score.
// Pure: the invoker and the ports are injected, nothing here reads storage, network or globals.
export const HARNESS_LABEL = 'harness only, quality NOT measured';

/**
 * @param {{
 *   ports: { id: string, version: string, checksum: string }[],
 *   tasks: { id: string, role: string, intent: string }[],
 *   invoke: (call: { port: any, task: any }) => any,
 * }} args
 */
export function runHarness(args) {
  const ports = Array.isArray(args?.ports) ? args.ports : [];
  const tasks = Array.isArray(args?.tasks) ? args.tasks : [];
  /** @type {any[]} */
  const rows = [];
  for (const task of tasks) {
    const port = ports.find((p) => p && p.id === task.role) || null;
    if (!port) {
      rows.push({ label: HARNESS_LABEL, task: task.id, role: task.role, status: 'no-port', detail: 'no port for this role, so nothing was attempted' });
      continue;
    }
    try {
      const out = args.invoke({ port, task });
      rows.push({ label: HARNESS_LABEL, task: task.id, role: task.role, status: 'stub-ran', detail: String(out && out.detail ? out.detail : 'the stub invoked the port') });
    } catch (err) {
      rows.push({ label: HARNESS_LABEL, task: task.id, role: task.role, status: 'refused', detail: String((err && /** @type {any} */ (err).message) || err) });
    }
  }
  return {
    label: HARNESS_LABEL,
    score: null,              // there is no score, by construction
    qualityMeasured: false,
    tasks: tasks.length,
    rows,
  };
}

/** A markdown rendering that cannot be mistaken for a quality result: the label is the first line and the last line. */
export function renderHarnessReport(report) {
  const lines = [`# Measurement harness (${HARNESS_LABEL})`, ''];
  lines.push('This report records plumbing only. No quality score was produced and none should be read into it.', '');
  for (const row of report.rows || []) lines.push(`- ${row.task} (${row.role}): ${row.status} - ${row.detail}`);
  lines.push('', `(${HARNESS_LABEL})`);
  return lines.join('\n');
}

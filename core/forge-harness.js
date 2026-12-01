// core/forge-harness.js
// Forge V6 P4 slice 9 - a thin live wrapper over the stub harness. It runs the registered ports through a labelled stub
// and returns a report. It measures plumbing, NOT quality: there is no score, and the label is on every row.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) return;

  var LABEL = 'harness only, quality NOT measured';

  function tasksFor(ports) {
    // One stub task per role, so the plumbing (port lookup, invoke, refusal) is exercised for every registered brain.
    return ports.map(function (p) {
      return { id: 'stub:' + p.id, role: p.id, intent: 'stub invocation to exercise the port, not to judge the brain' };
    });
  }

  function measure(opts) {
    var b = root.ForgeV6Brains;
    if (!b || typeof b.runHarness !== 'function') return { label: LABEL, qualityMeasured: false, score: null, rows: [], error: 'core/forge-v6-brains.bundle.js is not loaded' };
    var ports = (Forge.brainsPorts && Forge.brainsPorts.list()) || [];
    if (!ports.length) return { label: LABEL, qualityMeasured: false, score: null, rows: [], error: 'no brain ports are built, so there is nothing to measure' };
    var tasks = (opts && opts.tasks) || tasksFor(ports);
    return b.runHarness({
      ports: ports,
      tasks: tasks,
      invoke: function (call) {
        // The port's invoke is deliberately not wired to a model gateway (slice 7), so this records the refusal instead
        // of pretending a run happened.
        call.port.invoke({ schemaVersion: '1', intent: call.task.intent, runId: 'harness', taskId: call.task.id });
        return { detail: 'invoke returned without a refusal, which this stub does not expect' };
      },
    });
  }

  function report(opts) {
    var r = measure(opts);
    var b = root.ForgeV6Brains;
    var text = b && typeof b.renderHarnessReport === 'function' ? b.renderHarnessReport(r) : '# Measurement harness (' + LABEL + ')\n\n' + (r.error || '');
    return { label: LABEL, qualityMeasured: false, report: r, text: text };
  }

  Forge.harness = Object.freeze({ label: LABEL, measure: measure, report: report });
})(typeof window !== 'undefined' ? window : this);

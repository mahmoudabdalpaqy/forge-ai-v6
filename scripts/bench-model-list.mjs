// What "the app listed its models" means for the benchmark.
//
// The benchmark used to wait, inside the page, for the model select to hold MORE THAN ONE option. A runner that pulls one
// model per job has exactly one, the app lists it correctly, and the wait could never be satisfied: every row failed "the app
// lists the local models" after three minutes with a timeout, which reads like the app is broken and was not. A one-model
// machine is the normal case for a local model, not an edge case.
//
// The rule: the list is ready when it has at least one usable entry and, when a model is named, that model is in it.
/**
 * @param {unknown} values the option values the app's model select holds
 * @param {unknown} model the model under test
 * @returns {boolean} whether the app has listed the models and the one under test is among them
 */
export function modelListReady(values, model) {
  const list = Array.isArray(values) ? values.filter((v) => typeof v === 'string' && v.trim() !== '') : [];
  if (list.length === 0) return false;
  const want = typeof model === 'string' ? model.trim() : '';
  if (!want) return false;
  return list.includes(want);
}

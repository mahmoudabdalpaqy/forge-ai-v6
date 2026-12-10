// D3, TD-01: the explicit pipeline. The AI functions used to be decorated by REASSIGNING global bindings in app8..app13, so the
// order the <script> tags happen to load in decided what ran, and reading one file could not tell you the chain. Here each
// function has a name, a base, and an ordered list of middleware with an id each.
//
// Load order still matters in one way: this file must load before the app scripts that register middleware (it is placed right
// after core/forge-engine.js). After that, adding a step is a call, not an edit to another file's global.
//
// What this proves: the chain is a list you can print, and the last middleware registered runs first - which is what the old
// rebinding did, so a moved wrapper keeps its behavior. What it does not prove: that any given middleware is right.
(function (root) {
  'use strict';
  const Forge = root.Forge || (root.Forge = {});
  const ai = Forge.ai || (Forge.ai = {});
  const cores = Object.create(null);
  const chains = Object.create(null);

  /** The pipeline for one function: the base, then the middleware in the order they were registered. */
  function run(name, args) {
    const base = cores[name];
    if (typeof base !== 'function') throw new Error('no base registered for ' + String(name));
    const list = chains[name] || [];
    // The LAST registered middleware is the OUTERMOST, exactly as a later script's reassignment wrapped an earlier one.
    const inner = list.reduce((next, step) => (callArgs) => step.fn(callArgs, next), (callArgs) => base.apply(ai, callArgs));
    return inner(args || []);
  }

  ai.pipeline = Object.freeze({
    /** Register the base a named chain ends at. Replacing a base is allowed and keeps the chain. */
    core(name, fn) {
      if (typeof name !== 'string' || !name) throw new Error('a pipeline core needs a name');
      if (typeof fn !== 'function') throw new Error('a pipeline core must be a function');
      // A binding made by bind() already ends at the chain, so registering it as the base would call itself forever. That is the
      // exact mistake the old rebinding pattern invited, so it is refused by name instead of becoming a stack overflow.
      if (fn.__pipelineName === name) throw new Error('the base for ' + name + ' cannot be the pipeline binding for ' + name);
      cores[name] = fn;
      return fn;
    },
    /** Add one middleware to the end of a chain. It receives (args, next) and must call next(args) to continue. */
    use(name, id, fn) {
      if (typeof name !== 'string' || !name) throw new Error('a pipeline step needs a function name');
      if (typeof id !== 'string' || !id) throw new Error('a pipeline step needs an id, so the chain can be printed');
      if (typeof fn !== 'function') throw new Error('a pipeline step must be a function');
      const list = chains[name] || (chains[name] = []);
      if (list.some((s) => s.id === id)) throw new Error('the pipeline already has a step called ' + id + ' on ' + name);
      list.push(Object.freeze({ id, fn }));
      return ai.pipeline;
    },
    /** The step ids for one function, outermost last, in the order they run. */
    order(name) { return (chains[name] || []).map((s) => s.id); },
    /** Every chain, so a person can read what runs without opening six files. */
    describe() {
      const out = {};
      for (const name of Object.keys(cores)) out[name] = ai.pipeline.order(name);
      return out;
    },
    has(name) { return typeof cores[name] === 'function'; },
    run,
  });

  /**
   * The function the app calls. It stays one binding whose behavior comes from the chain, so nothing else has to rebind it.
   * @param {string} name
   */
  ai.bind = function bind(name) {
    const fn = function () { return run(name, Array.prototype.slice.call(arguments)); };
    fn.__pipelineName = name;
    ai[name] = fn;
    return fn;
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

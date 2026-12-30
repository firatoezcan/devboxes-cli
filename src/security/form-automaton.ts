export type Form = { form: string; caseless: boolean };

export type Writing = readonly (readonly Form[])[];

export type Span = readonly [from: number, to: number];

export type KnownMatch = readonly [start: number, rank: number, end: number];

type Machine = {
  code: Uint16Array;
  caseless: Uint8Array;
  completes: Uint8Array;
  follows: (readonly number[] | undefined)[];
  entries: (readonly number[])[];
};

const folded = (code: number) => (code >= 65 && code <= 70 ? code + 32 : code);

const machineOf = (writings: readonly (Writing | null)[]): Machine => {
  const size = writings.reduce(
    (total, writing) =>
      total +
      (writing ?? []).reduce(
        (sum, forms) => sum + forms.reduce((length, { form }) => length + form.length, 0),
        0,
      ),
    0,
  );
  const machine: Machine = {
    code: new Uint16Array(size),
    caseless: new Uint8Array(size),
    completes: new Uint8Array(size),
    follows: [],
    entries: [],
  };
  let next = 0;
  for (const writing of writings) {
    const firsts = (writing ?? []).map((forms) =>
      forms.map(({ form, caseless }) => {
        const first = next;
        for (let offset = 0; offset < form.length; offset++) {
          machine.code[next] = form.charCodeAt(offset);
          machine.caseless[next] = caseless ? 1 : 0;
          next += 1;
        }
        return first;
      }),
    );
    machine.entries.push(firsts[0] ?? []);
    firsts.forEach((segment, index) =>
      segment.forEach((first, form) => {
        const last = first + (writing?.[index]?.[form]?.form.length ?? 1) - 1;
        const following = firsts[index + 1];
        if (following) machine.follows[last] = following;
        else machine.completes[last] = 1;
      }),
    );
  }
  return machine;
};

const step = (
  machine: Machine,
  state: number,
  code: number,
  onward: (state: number) => void,
): boolean => {
  if ((machine.caseless[state] ? folded(code) : code) !== machine.code[state]) return false;
  if (machine.completes[state]) return true;
  const follows = machine.follows[state];
  if (follows) for (const following of follows) onward(following);
  else onward(state + 1);
  return false;
};

const openings = (writing: Writing) => {
  const keys = new Set<number>();
  const extend = (prefix: string, index: number) => {
    if (prefix.length >= 2)
      keys.add(folded(prefix.charCodeAt(0)) * 65536 + folded(prefix.charCodeAt(1)));
    else if (index === writing.length) keys.add(-1 - folded(prefix.charCodeAt(0)));
    else for (const { form } of writing[index] ?? []) extend(prefix + form, index + 1);
  };
  extend("", 0);
  return keys;
};

export const leftmostFirstMatches = (writings: readonly (Writing | null)[]) => {
  const machine = machineOf(writings);
  const opening = new Map<number, number[]>();
  const opens = new Uint8Array(65536);
  writings.forEach((writing, rank) => {
    if (!writing) return;
    for (const key of openings(writing)) {
      opening.set(key, [...(opening.get(key) ?? []), rank]);
      const first = key < 0 ? -1 - key : Math.floor(key / 65536);
      opens[first] = 1;
      if (first >= 97 && first <= 102) opens[first - 32] = 1;
    }
  });
  const seen = new Int32Array(machine.code.length).fill(-1);
  let generation = 0;
  return (text: string, knownMatches: readonly KnownMatch[]): Span[] => {
    const known = new Map<number, Map<number, number>>();
    for (const [start, rank, end] of knownMatches)
      known.set(start, (known.get(start) ?? new Map<number, number>()).set(rank, end));
    const knownStarts = [...known.keys()].sort((left, right) => left - right);
    let nextKnown = 0;
    const knownAt = (at: number) => {
      while (nextKnown < knownStarts.length && (knownStarts[nextKnown] ?? at) < at) nextKnown += 1;
      return knownStarts[nextKnown] === at;
    };
    const textRanksAt = (at: number) => {
      const first = folded(text.charCodeAt(at));
      return [
        ...(at + 1 < text.length
          ? (opening.get(first * 65536 + folded(text.charCodeAt(at + 1))) ?? [])
          : []),
        ...(opening.get(-1 - first) ?? []),
      ];
    };
    const spans: Span[] = [];
    let states: number[] = [];
    let starts: number[] = [];
    let nextStates: number[] = [];
    let nextStarts: number[] = [];
    let match: Span | null = null;
    for (let at = 0; at <= text.length;) {
      if (match === null && at < text.length) {
        const knownHere = knownAt(at) ? known.get(at) : undefined;
        if (knownHere || opens[text.charCodeAt(at)]) {
          const ranks = [...new Set([...(knownHere?.keys() ?? []), ...textRanksAt(at)])].sort(
            (left, right) => left - right,
          );
          for (const rank of ranks) {
            const end = knownHere?.get(rank);
            for (const state of end === undefined ? (machine.entries[rank] ?? []) : [-1 - end]) {
              states.push(state);
              starts.push(at);
            }
          }
        }
      }
      const head = states[0];
      if (head !== undefined && head < 0) {
        match = [starts[0] ?? at, -1 - head];
        states = [];
        starts = [];
      }
      if (states.length === 0) {
        if (match) {
          spans.push(match);
          at = match[1];
          match = null;
          let low = 0;
          let high = knownStarts.length;
          while (low < high) {
            const middle = (low + high) >> 1;
            if ((knownStarts[middle] ?? 0) < at) low = middle + 1;
            else high = middle;
          }
          nextKnown = low;
          continue;
        }
        at += 1;
        if (opening.size === 0) {
          if (!knownAt(at)) at = knownStarts[nextKnown] ?? text.length + 1;
        } else while (at < text.length && !knownAt(at) && !opens[text.charCodeAt(at)]) at += 1;
        continue;
      }
      if (at === text.length) {
        states = [];
        starts = [];
        continue;
      }
      generation += 1;
      nextStates.length = 0;
      nextStarts.length = 0;
      const code = text.charCodeAt(at);
      for (let index = 0; index < states.length; index++) {
        const state = states[index] ?? 0;
        const start = starts[index] ?? 0;
        if (state < 0) {
          if (-1 - state === at + 1) {
            match = [start, at + 1];
            break;
          }
          nextStates.push(state);
          nextStarts.push(start);
          continue;
        }
        const completed = step(machine, state, code, (following) => {
          if (seen[following] === generation) return;
          seen[following] = generation;
          nextStates.push(following);
          nextStarts.push(start);
        });
        if (completed) {
          match = [start, at + 1];
          break;
        }
      }
      [states, nextStates] = [nextStates, states];
      [starts, nextStarts] = [nextStarts, starts];
      at += 1;
    }
    return spans;
  };
};

export const unfinishedStart = (text: string, writing: Writing) => {
  const machine = machineOf([writing]);
  const longest = writing.reduce(
    (length, forms) => length + Math.max(...forms.map(({ form }) => form.length)),
    0,
  );
  const seen = new Int32Array(machine.code.length).fill(-1);
  let states: number[] = [];
  let starts: number[] = [];
  let nextStates: number[] = [];
  let nextStarts: number[] = [];
  for (let at = Math.max(0, text.length - longest); at < text.length; at++) {
    for (const state of machine.entries[0] ?? []) {
      states.push(state);
      starts.push(at);
    }
    nextStates.length = 0;
    nextStarts.length = 0;
    const code = text.charCodeAt(at);
    for (let index = 0; index < states.length; index++) {
      const start = starts[index] ?? 0;
      step(machine, states[index] ?? 0, code, (following) => {
        if (seen[following] === at) return;
        seen[following] = at;
        nextStates.push(following);
        nextStarts.push(start);
      });
    }
    [states, nextStates] = [nextStates, states];
    [starts, nextStarts] = [nextStarts, starts];
  }
  return starts[0] ?? text.length;
};

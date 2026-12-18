// Place search over the static shards that scripts/places.py builds.
const cache = new Map();

// Same as key() in scripts/places.py.
const key = (s) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

function load(file) {
  if (!cache.has(file)) {
    cache.set(file, fetch(new URL(`places/${file}.json`, import.meta.url)).then((r) => {
      if (r.ok) return r.json();
      if (r.status === 404) return null; // no place starts like this
      throw new Error(r.status);
    }).catch((e) => { cache.delete(file); throw e; }));
  }
  return cache.get(file);
}

async function shard(prefix) {
  const data = await load(prefix);
  return (data?.places || []).map(([name, admin, lat, lon, ...others]) =>
    ({ keys: [key(name), ...others], place: { name, admin: data.admins[admin], lat, lon } }));
}

// One letter wrong, missing, extra, or swapped with the next.
function oneTypo(a, b) {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y
    || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

async function matches(q) {
  if (q.length < 2) return [];
  const splits = await load("split-prefixes");
  let prefix = q.slice(0, 2);
  while (splits.includes(prefix) && q.length > prefix.length) prefix = q.slice(0, prefix.length + 1);
  const rows = await shard(prefix);
  const exact = rows.filter((r) => r.keys.includes(q));
  const starts = rows.filter((r) => !exact.includes(r) && r.keys.some((k) => k.startsWith(q)));
  const typos = !exact.length && starts.length < 8 && q.length > 4
    ? (await shard(q.slice(0, 2))).filter((r) => r.keys.some((k) => !k.startsWith(q) && oneTypo(q, k)))
    : [];
  return [...exact, ...starts, ...typos].map((r) => r.place);
}

async function find(query) {
  try {
    let found = await matches(key(query));
    const [, name, city] = query.trim().match(/^(.+?)[\s,]+(\S+)$/) ?? [];
    if (!found.length && city) { // "koramangala bangalore": the places called that, nearest to the city first
      const [there] = await matches(key(city));
      const gap = (p) => Math.hypot(p.lat - there.lat, p.lon - there.lon);
      if (there) found = (await matches(key(name))).filter((p) => gap(p) < 1).sort((a, b) => gap(a) - gap(b));
    }
    return found.slice(0, 8);
  } catch {
    return [];
  }
}

let latest;

// Up to 8 of {name, admin, lat, lon}. A call overtaken by a newer one resolves to the newer one's places.
export async function searchPlaces(query) {
  latest = find(query);
  let run, places;
  do places = await (run = latest); while (run !== latest);
  return places;
}

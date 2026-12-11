// Gym Tracker — Cloudflare Worker + Supabase
// Identity: Supabase Auth magic links (the browser talks to Supabase Auth directly with the anon key).
// Data: Supabase Postgres via PostgREST, accessed only from this Worker with the service role key.
// Config: SUPABASE_URL as a var; SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY and LEGACY_USERS as secrets.

const PROGRAMS = {
  fullbody: {
    name: "Full body",
    blurb: "3 days a week. Alternate A and B with a rest day between. Good starting point.",
    days: {
      A: ["Leg press", "Chest press machine", "Seated cable row", "Dumbbell Romanian deadlift", "Seated shoulder press machine", "Plank (seconds)"],
      B: ["Goblet squat", "Lat pulldown", "Incline dumbbell press", "Seated leg curl", "Cable face pull", "Dead bug (reps per side)"],
    },
  },
  split: {
    name: "Muscle split",
    blurb: "4–5 days a week, each day on a muscle group. Do Push, Pull, Legs, Upper in order; add Lower as a fifth day when you can.",
    days: {
      Push: ["Chest press machine", "Incline dumbbell press", "Seated shoulder press machine", "Cable chest fly", "Dumbbell lateral raise", "Triceps pushdown"],
      Pull: ["Lat pulldown", "Seated cable row", "Single-arm dumbbell row", "Cable face pull", "Dumbbell biceps curl", "Cable hammer curl"],
      Legs: ["Leg press", "Dumbbell Romanian deadlift", "Seated leg curl", "Leg extension", "Walking lunges (reps per side)", "Standing calf raise"],
      Upper: ["Chest press machine", "Lat pulldown", "Seated shoulder press machine", "Seated cable row", "Cable face pull", "Plank (seconds)"],
      Lower: ["Goblet squat", "Seated leg curl", "Leg extension", "Hip thrust machine", "Standing calf raise", "Dead bug (reps per side)"],
    },
  },
};
// Every workout day across programs, keyed by day name (used for validation and the guided flow).
// Equipment variations for the muscle split, keyed by the default exercise. Each logs under its own name,
// so every variation keeps its own history and personal best.
const VARIANTS = {
  "Chest press machine": ["Barbell bench press", "Dumbbell bench press", "Cable chest press"],
  "Incline dumbbell press": ["Incline barbell bench press", "Incline machine press", "Push-ups (reps)"],
  "Seated shoulder press machine": ["Barbell overhead press", "Dumbbell shoulder press", "Arnold press"],
  "Cable chest fly": ["Dumbbell fly", "Pec deck machine", "Push-ups (reps)"],
  "Dumbbell lateral raise": ["Cable lateral raise", "Machine lateral raise", "Barbell upright row"],
  "Triceps pushdown": ["Overhead cable triceps extension", "Dumbbell skull crushers", "Close-grip barbell bench press", "Dips (reps)"],
  "Lat pulldown": ["Pull-ups (reps)", "Assisted pull-up machine", "Straight-arm cable pulldown"],
  "Seated cable row": ["Barbell bent-over row", "Chest-supported dumbbell row", "Machine row"],
  "Single-arm dumbbell row": ["Single-arm cable row", "T-bar row", "Inverted row (reps)"],
  "Cable face pull": ["Rear delt fly machine", "Bent-over dumbbell rear delt fly", "Band pull-apart"],
  "Dumbbell biceps curl": ["Barbell curl", "Cable curl", "Preacher curl machine"],
  "Cable hammer curl": ["Dumbbell hammer curl", "Incline dumbbell curl", "Reverse barbell curl"],
  "Leg press": ["Barbell back squat", "Hack squat machine", "Goblet squat"],
  "Dumbbell Romanian deadlift": ["Barbell Romanian deadlift", "Barbell deadlift", "Cable pull-through"],
  "Seated leg curl": ["Lying leg curl machine", "Nordic hamstring curl (reps)", "Stability ball leg curl (reps)"],
  "Leg extension": ["Bulgarian split squat (reps per side)", "Sissy squat (reps)", "Barbell front squat"],
  "Walking lunges (reps per side)": ["Reverse lunges (reps per side)", "Bulgarian split squat (reps per side)", "Step-ups (reps per side)"],
  "Standing calf raise": ["Seated calf raise machine", "Leg press calf raise", "Single-leg calf raise (reps per side)"],
  "Plank (seconds)": ["Side plank (seconds per side)", "Hanging knee raise (reps)", "Ab wheel rollout (reps)", "Cable crunch"],
  "Goblet squat": ["Barbell back squat", "Barbell front squat", "Hack squat machine"],
  "Hip thrust machine": ["Barbell hip thrust", "Dumbbell hip thrust", "Glute bridge (reps)", "Cable kickback (reps per side)"],
  "Dead bug (reps per side)": ["Cable crunch", "Hanging knee raise (reps)", "Ab wheel rollout (reps)"],
};
// Each day is a list of slots: [default exercise, ...variations]. Only the split program offers variations.
const slotsOf = (programKey, names) => names.map(n => programKey === "split" && VARIANTS[n] ? [n, ...VARIANTS[n]] : [n]);
const PROGRAM_SLOTS = Object.fromEntries(Object.entries(PROGRAMS).map(([k, p]) => [k, { ...p, days: Object.fromEntries(Object.entries(p.days).map(([d, names]) => [d, slotsOf(k, names)])) }]));
// Every exercise allowed on each day, including variations (used to validate what gets logged).
const WORKOUTS = Object.fromEntries(Object.values(PROGRAM_SLOTS).flatMap(p => Object.entries(p.days).map(([d, slots]) => [d, slots.flat()])));

const CUES = {
  "Leg press": "Feet shoulder-width on the plate. Lower until the knees are near 90°, press back up without locking out.",
  "Chest press machine": "Handles level with mid-chest. Press smoothly and control the return; don't let the stack slam.",
  "Seated cable row": "Sit tall, pull the handle to your stomach and squeeze the shoulder blades together, then return slowly.",
  "Dumbbell Romanian deadlift": "Soft knees, hinge at the hips with a flat back, dumbbells close to the legs, stand up by squeezing the glutes.",
  "Seated shoulder press machine": "Press up without shrugging the shoulders. Stop just short of locking the elbows.",
  "Plank (seconds)": "Straight line from head to heels, squeeze the glutes, keep breathing. Log the seconds held as reps.",
  "Goblet squat": "Hold the dumbbell at your chest, sit down between the knees with the chest up, drive through the heels.",
  "Lat pulldown": "Lean back slightly, pull the bar to the upper chest with the elbows down, control it back up.",
  "Incline dumbbell press": "Bench at about 30°. Lower the dumbbells to chest level, press up and slightly inward.",
  "Seated leg curl": "Pad just above the ankles. Curl all the way, then return slowly without letting the stack drop.",
  "Cable face pull": "Rope at face height. Pull toward the forehead with the elbows high, squeeze the rear shoulders.",
  "Dead bug (reps per side)": "Lower back pressed into the floor. Extend the opposite arm and leg, exhale as you extend, alternate sides.",
  "Cable chest fly": "Handles at chest height, slight bend in the elbows. Bring the hands together in front of the chest and open slowly.",
  "Dumbbell lateral raise": "Raise to shoulder height with a slight elbow bend, lead with the elbows, lower under control. Keep it light.",
  "Triceps pushdown": "Elbows pinned to the sides. Push the bar or rope down until the arms are straight, then let it rise slowly.",
  "Single-arm dumbbell row": "One hand on the bench, flat back. Pull the dumbbell to the hip, squeeze, lower slowly. Log reps per arm.",
  "Dumbbell biceps curl": "Elbows still at the sides. Curl up without swinging, lower slowly to a full stretch.",
  "Cable hammer curl": "Rope with palms facing each other. Curl to the shoulders, elbows stay put, lower slowly.",
  "Leg extension": "Pad on the shins, extend fully and pause for a second at the top, lower slowly.",
  "Walking lunges (reps per side)": "Long step, back knee toward the floor, front shin vertical. Push through the front heel. Log steps per leg.",
  "Standing calf raise": "Full stretch at the bottom, pause at the top. Slow and controlled, no bouncing.",
  "Hip thrust machine": "Pad above the hips, chin tucked. Drive up until the hips are fully extended and squeeze the glutes at the top.",
  "Barbell bench press": "Feet planted, shoulder blades pinched, bar to mid-chest with elbows about 45°. Press up and slightly back. Use a spotter or safeties.",
  "Dumbbell bench press": "Dumbbells over the chest, lower until the elbows are just below the bench, press up and in.",
  "Cable chest press": "Cables at shoulder height, step forward into a split stance, press forward and squeeze the chest.",
  "Incline barbell bench press": "Bench at 30°, bar to the upper chest, elbows tucked a little. Don't bounce it off the chest.",
  "Incline machine press": "Seat so the handles start at upper-chest height. Press smoothly, control the return.",
  "Push-ups (reps)": "Hands under the shoulders, body straight, chest to the floor and back up. Log 0 lbs and the reps.",
  "Barbell overhead press": "Bar at the collarbone, brace the core, press straight up and move the head through at the top. No leg drive.",
  "Dumbbell shoulder press": "Dumbbells at shoulder height, palms forward, press up without the elbows flaring behind you.",
  "Arnold press": "Start palms facing you at shoulder height, rotate the palms out as you press overhead, reverse on the way down.",
  "Dumbbell fly": "Slight elbow bend, lower the dumbbells out wide until you feel a chest stretch, bring them back over the chest.",
  "Pec deck machine": "Elbows level with the shoulders, bring the pads together in front of the chest, open slowly.",
  "Cable lateral raise": "Cable low and across the body, raise the arm out to shoulder height, lower under control.",
  "Machine lateral raise": "Pads on the upper arms, raise to shoulder height, pause, lower slowly.",
  "Barbell upright row": "Wide grip, pull the bar to the lower chest with the elbows high, lower slowly. Skip it if the shoulders pinch.",
  "Overhead cable triceps extension": "Rope overhead, elbows by the ears, extend fully and return slowly for a stretch.",
  "Dumbbell skull crushers": "Lying down, lower the dumbbells beside the head by bending only the elbows, extend back up.",
  "Close-grip barbell bench press": "Hands about shoulder-width, elbows tucked, bar to the lower chest, press up.",
  "Dips (reps)": "Lean slightly forward, lower until the upper arms are parallel, press up. Log 0 lbs (or added weight) and reps.",
  "Pull-ups (reps)": "Hang fully, pull the chest to the bar leading with the elbows, lower all the way. Log 0 lbs (or added weight).",
  "Assisted pull-up machine": "Knees on the pad; the weight you pick is the help, so less weight is harder. Pull the chest to the bar.",
  "Straight-arm cable pulldown": "Standing, arms nearly straight, push the bar down to the thighs with the lats, return slowly.",
  "Barbell bent-over row": "Hinge to about 45°, flat back, row the bar to the lower chest, squeeze the back, lower slowly.",
  "Chest-supported dumbbell row": "Chest on an incline bench, row the dumbbells to the hips, squeeze the shoulder blades.",
  "Machine row": "Chest on the pad, pull the handles back with the elbows, squeeze, return under control.",
  "Single-arm cable row": "Split stance, pull the handle to the hip with one arm, rotate slightly, return slowly. Log reps per arm.",
  "T-bar row": "Chest up, hinge forward, pull the handles to the chest, squeeze the back.",
  "Inverted row (reps)": "Hang under a bar, body straight, pull the chest to the bar, lower slowly. Log 0 lbs and reps.",
  "Rear delt fly machine": "Chest on the pad, arms level with the shoulders, open the arms back, squeeze, return slowly.",
  "Bent-over dumbbell rear delt fly": "Hinge forward, slight elbow bend, raise the dumbbells out to the sides, squeeze the rear shoulders.",
  "Band pull-apart": "Band at shoulder height, arms straight, pull it apart to the chest, squeeze, return slowly. Log 0 lbs.",
  "Barbell curl": "Elbows at the sides, curl the bar up without swinging, lower slowly to straight arms.",
  "Cable curl": "Low cable, elbows still, curl to the shoulders, lower slowly for constant tension.",
  "Preacher curl machine": "Upper arms flat on the pad, curl fully, lower almost to straight without resting.",
  "Dumbbell hammer curl": "Palms facing each other, curl to the shoulders, elbows stay put, lower slowly.",
  "Incline dumbbell curl": "Seated on an incline bench, arms hanging back, curl up without moving the elbows forward.",
  "Reverse barbell curl": "Palms down, curl the bar up with the forearms, lower slowly. Go light.",
  "Barbell back squat": "Bar on the upper back, brace, sit down between the knees until the thighs are at least parallel, drive up. Use safeties.",
  "Hack squat machine": "Back flat on the pad, feet mid-platform, lower to about 90° and press through the whole foot.",
  "Barbell Romanian deadlift": "Soft knees, hinge at the hips with a flat back, bar close to the legs, stand up by squeezing the glutes.",
  "Barbell deadlift": "Bar over mid-foot, flat back, push the floor away and stand tall. Lower with a hip hinge. Start light and learn the form first.",
  "Cable pull-through": "Face away from a low cable, rope between the legs, hinge forward and drive the hips through.",
  "Lying leg curl machine": "Pad above the heels, hips down, curl fully and return slowly.",
  "Nordic hamstring curl (reps)": "Ankles held, lower the body forward as slowly as you can, push back up with hands if needed. Log 0 lbs.",
  "Stability ball leg curl (reps)": "Heels on the ball, hips up, pull the ball in with the heels, extend slowly. Log 0 lbs.",
  "Bulgarian split squat (reps per side)": "Rear foot on a bench, lower straight down until the front thigh is parallel, drive up. Log reps per leg.",
  "Sissy squat (reps)": "Hold a support, lean back and bend the knees forward, lower as far as the quads allow, return. Log 0 lbs.",
  "Barbell front squat": "Bar on the front of the shoulders, elbows high, sit straight down and drive up keeping the chest tall.",
  "Reverse lunges (reps per side)": "Step back, lower the back knee toward the floor, push through the front heel to stand. Log reps per leg.",
  "Step-ups (reps per side)": "Whole foot on the box, drive through that heel to stand up, lower slowly. Log reps per leg.",
  "Seated calf raise machine": "Pad on the thighs, full stretch at the bottom, pause at the top. Slow and controlled.",
  "Leg press calf raise": "Toes on the bottom edge of the platform, press through the balls of the feet, full stretch each rep.",
  "Single-leg calf raise (reps per side)": "Hold a support, raise on one foot with a pause at the top, lower to a stretch. Log reps per leg.",
  "Side plank (seconds per side)": "Elbow under the shoulder, hips lifted and stacked, body straight. Log the seconds held per side.",
  "Hanging knee raise (reps)": "Hang from the bar, raise the knees toward the chest without swinging, lower slowly. Log 0 lbs.",
  "Ab wheel rollout (reps)": "From the knees, roll out as far as you can keep the back flat, pull back with the abs. Log 0 lbs.",
  "Cable crunch": "Kneel facing a high cable, rope behind the head, crunch the elbows toward the knees, return slowly.",
  "Barbell hip thrust": "Upper back on a bench, bar over the hips with a pad, drive up until the hips are level and squeeze the glutes.",
  "Dumbbell hip thrust": "Upper back on a bench, dumbbell on the hips, drive up and squeeze the glutes at the top.",
  "Glute bridge (reps)": "On your back, knees bent, drive the hips up and squeeze the glutes, lower slowly. Log 0 lbs.",
  "Cable kickback (reps per side)": "Ankle strap on a low cable, kick the leg back with the glute, control the return. Log reps per leg.",
};

// Logs saved before accounts existed are attached to whoever signs in with an email listed in
// the LEGACY_USERS secret (JSON: {"email": "name in the old logs", ...}), and those people are
// made buddies with each other automatically. Kept out of git so the emails stay private.
// Emails in the TRAINERS secret (a JSON array) see, and can log for, everyone with a profile, not just buddies.
function trainers(env) {
  try { return JSON.parse(env.TRAINERS || "[]").map(e => String(e).toLowerCase()); } catch { return []; }
}

function legacyUsers(env) {
  // Emails are matched lowercased, the same way sign-in emails are.
  try { return Object.fromEntries(Object.entries(JSON.parse(env.LEGACY_USERS || "{}")).map(([e, n]) => [String(e).trim().toLowerCase(), n])); }
  catch { return {}; }
}

// Recommended sets × reps. "target" is the rep count prefilled when someone has no history yet.
const RX = {
  "Plank (seconds)": { sets: 4, reps: "30–60 s", target: 30 },
  "Dead bug (reps per side)": { sets: 4, reps: "10 per side", target: 10 },
  "Walking lunges (reps per side)": { sets: 4, reps: "10 per leg", target: 10 },
  "Single-arm dumbbell row": { sets: 4, reps: "10–12 per arm", target: 10 },
  "Seated leg curl": { sets: 4, reps: "12–15", target: 12 },
  "Leg extension": { sets: 4, reps: "12–15", target: 12 },
  "Cable face pull": { sets: 4, reps: "15", target: 15 },
  "Cable chest fly": { sets: 4, reps: "12–15", target: 12 },
  "Dumbbell lateral raise": { sets: 4, reps: "12–15", target: 12 },
  "Triceps pushdown": { sets: 4, reps: "12–15", target: 12 },
  "Cable hammer curl": { sets: 4, reps: "12", target: 12 },
  "Standing calf raise": { sets: 4, reps: "15", target: 15 },
  "Hip thrust machine": { sets: 4, reps: "10–12", target: 10 },
};
const RX_DEFAULT = { sets: 4, reps: "10–12", target: 10 };
for (const [base, vs] of Object.entries(VARIANTS)) for (const v of vs) if (!RX[v] && RX[base]) RX[v] = RX[base];

const PALETTE = ["#1F4FD8", "#D9772B", "#1E8E55", "#8E44AD", "#C2185B", "#00838F", "#6D4C41", "#455A64"];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return await api(request, env, url); }
      catch (e) { console.error(e); return json({ error: "Something went wrong on the server. Try again." }, 500); }
    }
    const cfg = JSON.stringify({ url: env.SUPABASE_URL || "", anonKey: env.SUPABASE_ANON_KEY || "" }).replace(/</g, "\\u003c");
    return new Response(HTML.replace("__SB_CONFIG__", cfg), { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};

// ---------- helpers ----------

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

const pub = p => ({ id: p.id, username: p.username, name: p.name, color: PALETTE[Number(p.seq || 0) % PALETTE.length] });
const q = encodeURIComponent;
const isDate = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return false;
  const t = Date.parse(s + "T00:00:00Z");
  return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};
const rowId = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

// PostgREST call with the service role key. Errors carry the HTTP status and Postgres code.
async function sb(env, path, opts = {}) {
  const method = opts.method || "GET";
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, authorization: "Bearer " + env.SUPABASE_SERVICE_KEY, "content-type": "application/json" };
  if (opts.prefer) headers.prefer = opts.prefer; else if (method !== "GET") headers.prefer = "return=representation";
  const r = await fetch(env.SUPABASE_URL + "/rest/v1/" + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await r.text();
  if (!r.ok) {
    let info = {}; try { info = JSON.parse(text); } catch {}
    throw Object.assign(new Error("Supabase " + r.status + ": " + text.slice(0, 300)), { status: r.status, code: info.code, hint: info.hint });
  }
  return text ? JSON.parse(text) : null;
}

// Reads every matching row. PostgREST caps each response (1000 rows by default), so page through.
async function sbAll(env, path) {
  const PAGE = 1000, out = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await sb(env, path + "&limit=" + PAGE + "&offset=" + offset);
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

// ---------- auth ----------

const b64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
let jwks = { keys: {}, at: 0 };

async function signingKey(env, kid) {
  const age = Date.now() - jwks.at;
  if (age > 600000 || (!jwks.keys[kid] && age > 60000)) {
    const r = await fetch(env.SUPABASE_URL + "/auth/v1/.well-known/jwks.json");
    if (r.ok) {
      const keys = {};
      for (const k of (await r.json()).keys || []) {
        if (k.kty === "EC" && k.crv === "P-256" && k.kid) {
          keys[k.kid] = await crypto.subtle.importKey("jwk", { kty: k.kty, crv: k.crv, x: k.x, y: k.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
        }
      }
      jwks = { keys, at: Date.now() };
    }
  }
  return jwks.keys[kid] || null;
}

// Checks a Supabase access token against the project's published signing keys, without a
// round trip to Supabase Auth. Returns the claims, null for a bad token, or undefined when the
// token isn't one we can check locally (then the caller asks Supabase Auth instead).
async function verifyJwt(env, token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, claims, sig;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
    sig = b64url(parts[2]);
  } catch { return null; }
  if (header.alg !== "ES256") return undefined;
  const key = await signingKey(env, header.kid);
  if (!key) return undefined;
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok || !(claims.exp > Date.now() / 1000) || claims.aud !== "authenticated" || claims.iss !== env.SUPABASE_URL + "/auth/v1" || !claims.sub) return null;
  return claims;
}

// Identifies the signed-in user from the browser's Supabase access token.
async function currentUser(request, env) {
  const auth = request.headers.get("authorization") || "";
  if (!/^Bearer \S+$/.test(auth)) return null;
  const claims = await verifyJwt(env, auth.slice(7));
  if (claims) return { id: claims.sub, email: String(claims.email || "").toLowerCase() };
  if (claims === null) return null;
  const r = await fetch(env.SUPABASE_URL + "/auth/v1/user", { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.id ? { id: u.id, email: String(u.email || "").toLowerCase() } : null;
}

async function friendsOf(env, uid) {
  const rows = await sb(env, "friendships?or=(requester_id.eq." + uid + ",addressee_id.eq." + uid + ")" +
    "&select=id,status,requester_id,addressee_id,requester:profiles!friendships_requester_id_fkey(id,seq,username,name),addressee:profiles!friendships_addressee_id_fkey(id,seq,username,name)");
  const accepted = [], incoming = [], outgoing = [];
  for (const f of rows) {
    const other = f.requester_id === uid ? f.addressee : f.requester;
    if (!other) continue;
    const item = { fid: f.id, ...pub(other) };
    if (f.status === "accepted") accepted.push(item);
    else if (f.addressee_id === uid) incoming.push(item);
    else outgoing.push(item);
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return { accepted: accepted.sort(byName), incoming: incoming.sort(byName), outgoing: outgoing.sort(byName) };
}

// ---------- API ----------

async function api(request, env, url) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_KEY) return json({ error: "Supabase isn't configured on the server yet" }, 500);
  const path = url.pathname.slice(5);
  const method = request.method;
  if (method === "POST" && !(request.headers.get("content-type") || "").includes("application/json")) return json({ error: "Expected JSON" }, 415);
  const body = async () => { try { return await request.json(); } catch { return {}; } };

  const me = await currentUser(request, env);
  if (!me) return method === "GET" && path === "me" ? json({ user: null, profile: null }) : json({ error: "Please sign in" }, 401);
  const needsCircle = path !== "me" && path !== "profile";
  const [profRows, friends] = await Promise.all([
    sb(env, "profiles?id=eq." + me.id + "&select=id,seq,email,username,name"),
    needsCircle ? friendsOf(env, me.id) : null,
  ]);
  me.profile = profRows[0] || null;
  if (method === "GET" && path === "me") return json({ user: { id: me.id, email: me.email }, profile: me.profile ? pub(me.profile) : null });

  // --- first-time profile ---
  if (method === "POST" && path === "profile") {
    if (me.profile) return json({ error: "Profile already set up" }, 409);
    const b = await body();
    const username = String(b.username || "").trim().toLowerCase().replace(/^@/, "");
    const name = String(b.name || "").trim();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return json({ error: "Username: 3–20 letters, numbers or underscores" }, 400);
    if (!name || name.length > 30) return json({ error: "Enter a display name (up to 30 characters)" }, 400);
    const taken = await sb(env, "profiles?username=eq." + q(username) + "&select=id");
    if (taken.length) return json({ error: "That username is taken" }, 409);
    // One transaction creates the profile, attaches any old logs and adds the original buddies,
    // so a failure part-way leaves nothing behind and trying again works.
    const legacy = legacyUsers(env), legacyName = legacy[me.email] || null;
    const crew = legacyName ? Object.keys(legacy).filter(e => e !== me.email) : [];
    let prof;
    try {
      prof = await sb(env, "rpc/create_profile", { method: "POST", body: {
        p_id: me.id, p_email: me.email, p_username: username, p_name: name, p_legacy_name: legacyName, p_crew: crew } });
    } catch (e) {
      // Unique violation: someone took the username a moment ago, or this profile was just created.
      if (e.code === "23505") return json({ error: /username/.test(e.message) ? "That username is taken" : "Profile already set up" }, 409);
      throw e;
    }
    return json({ ok: true, profile: pub(prof) });
  }
  if (!me.profile) return json({ error: "Finish setting up your profile first" }, 403);

  const isTrainer = trainers(env).includes(me.email);
  const everyone = isTrainer ? (await sb(env, "profiles?select=id,seq,username,name&order=name")).filter(p => p.id !== me.id).map(pub) : null;
  const circle = [pub(me.profile), ...(everyone || friends.accepted.map(({ fid, ...u }) => u))];
  const ids = circle.map(u => u.id);
  const inIds = "in.(" + ids.join(",") + ")";
  const nameOf = uid => (circle.find(u => u.id === uid) || {}).name;

  // --- data ---
  if (method === "GET" && path === "data") {
    const [weights, lifts] = await Promise.all([
      sbAll(env, "weights?user_id=" + inIds + "&select=id,user_id,logged_by,date,lbs&order=date.asc,id.asc"),
      sbAll(env, "lifts?user_id=" + inIds + "&select=id,user_id,logged_by,date,workout,exercise,weight,reps&order=date.desc,id.desc"),
    ]);
    return json({ user: pub(me.profile), trainer: isTrainer, people: circle, friends, workouts: WORKOUTS, programs: PROGRAM_SLOTS, cues: CUES, rx: RX, rxDefault: RX_DEFAULT, weights, lifts });
  }

  if (method === "POST" && path === "weight") {
    const b = await body();
    const uid = String(b.for || me.id);
    if (!ids.includes(uid)) return json({ error: "You can only log for yourself or a buddy" }, 403);
    const lbs = Number(b.lbs);
    if (!isDate(b.date) || !(lbs > 0 && lbs < 1500)) return json({ error: "Need a date and a weight" }, 400);
    await sb(env, "weights", { method: "POST", body: { user_id: uid, logged_by: me.id, person: nameOf(uid), date: b.date, lbs }, prefer: "return=minimal" });
    return json({ ok: true });
  }

  if (method === "POST" && path === "lifts") {
    const b = await body();
    const uid = String(b.for || me.id);
    if (!ids.includes(uid)) return json({ error: "You can only log for yourself or a buddy" }, 403);
    const raw = Array.isArray(b.sets) ? b.sets : [];
    const sets = raw.filter(x => x && (String(x.weight ?? "").trim() !== "" || String(x.reps ?? "").trim() !== ""))
                    .map(x => ({ weight: Number(x.weight), reps: Number(x.reps) }));
    const valid = isDate(b.date) && WORKOUTS[b.workout]?.includes(b.exercise) && sets.length > 0 && sets.length <= 20
      && sets.every(x => x.weight >= 0 && x.weight < 2000 && Number.isInteger(x.reps) && x.reps > 0 && x.reps < 10000);
    if (!valid) return json({ error: "Need a date, exercise and at least one set with weight and reps" }, 400);
    try {
      const saved = await sb(env, "rpc/replace_lifts", { method: "POST", body: {
        p_actor: me.id, p_user: uid, p_person: nameOf(uid), p_date: b.date, p_workout: b.workout, p_exercise: b.exercise, p_sets: sets } });
      return json({ ok: true, saved });
    } catch (e) {
      if (e.hint === "locked") return json({ error: nameOf(uid) + " already logged this exercise today, so only they can change it." }, 403);
      throw e;
    }
  }

  if (method === "DELETE" && (path === "weight" || path === "lift")) {
    const rowIds = (url.searchParams.get("ids") || url.searchParams.get("id") || "").split(",").map(rowId).filter(Boolean);
    if (!rowIds.length) return json({ error: "Missing id" }, 400);
    const table = path === "weight" ? "weights" : "lifts";
    // Your own rows, or rows you entered for a buddy.
    const gone = await sb(env, table + "?id=in.(" + rowIds.join(",") + ")&user_id=" + inIds + "&or=(user_id.eq." + me.id + ",logged_by.eq." + me.id + ")&select=id", { method: "DELETE" });
    if (!gone.length) return json({ error: "You can only delete your own entries or ones you logged for a buddy" }, 403);
    return json({ ok: true, deleted: gone.length });
  }

  // --- buddies ---
  if (method === "POST" && path === "friends/request") {
    const b = await body();
    const username = String(b.username || "").trim().toLowerCase().replace(/^@/, "");
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return json({ error: "Enter a username" }, 400);
    const [other] = await sb(env, "profiles?username=eq." + q(username) + "&select=id,seq,username,name");
    if (!other) return json({ error: "No one with that username yet. Ask them to sign in and set up their profile first." }, 404);
    if (other.id === me.id) return json({ error: "That's you" }, 400);
    const [existing] = await sb(env, "friendships?or=(and(requester_id.eq." + me.id + ",addressee_id.eq." + other.id + "),and(requester_id.eq." + other.id + ",addressee_id.eq." + me.id + "))&select=id,status,requester_id");
    if (existing) {
      if (existing.status === "accepted") return json({ error: other.name + " is already your buddy" }, 409);
      if (existing.requester_id === me.id) return json({ error: "Request already sent. Waiting for " + other.name + " to accept." }, 409);
      await sb(env, "friendships?id=eq." + existing.id, { method: "PATCH", body: { status: "accepted" }, prefer: "return=minimal" });
      return json({ ok: true, message: other.name + " had already asked you, so you're buddies now." });
    }
    await sb(env, "friendships", { method: "POST", body: { requester_id: me.id, addressee_id: other.id, status: "pending" }, prefer: "return=minimal" });
    return json({ ok: true, message: "Request sent to " + other.name + "." });
  }

  if (method === "POST" && path === "friends/accept") {
    const id = rowId((await body()).id);
    if (!id) return json({ error: "Missing id" }, 400);
    const rows = await sb(env, "friendships?id=eq." + id + "&addressee_id=eq." + me.id + "&status=eq.pending", { method: "PATCH", body: { status: "accepted" } });
    if (!rows.length) return json({ error: "Request not found" }, 404);
    return json({ ok: true });
  }

  if (method === "POST" && path === "friends/remove") {
    const id = rowId((await body()).id);
    if (!id) return json({ error: "Missing id" }, 400);
    await sb(env, "friendships?id=eq." + id + "&or=(requester_id.eq." + me.id + ",addressee_id.eq." + me.id + ")", { method: "DELETE", prefer: "return=minimal" });
    return json({ ok: true });
  }

  return json({ error: "Not found" }, 404);
}

// ---------- page ----------

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Gym Tracker</title>
<style>
  :root{
    --bg:#EEF2F1; --panel:#FFFFFF; --ink:#17232A; --muted:#66757C; --line:#D5DDDB;
    --accent:#1F4FD8; --accent-ink:#fff; --pb:#1E8E55; --danger:#B3261E;
    box-sizing:border-box;
  }
  @media (prefers-color-scheme: dark){
    :root{ --bg:#101A1E; --panel:#182428; --ink:#EEF2F1; --muted:#9AAAB0; --line:#2B3A40; --pb:#4CC287; --accent:#6C8CFF; }
  }
  *,*:before,*:after{box-sizing:inherit}
  html{scroll-padding-top:env(safe-area-inset-top,0px)}
  body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px)}
  main{max-width:640px;margin:0 auto;padding:20px 16px 48px}
  .top{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
  h1{font-size:28px;margin:8px 0 2px;letter-spacing:-.01em}
  .me{font-size:14px;color:var(--muted);white-space:nowrap}
  .link{background:none;border:0;color:var(--accent);cursor:pointer;font-size:14px;padding:0;margin-left:8px}
  .sub{color:var(--muted);margin:0 0 18px}
  h2{font-size:17px;margin:28px 0 10px}
  h3{font-size:13px;color:var(--muted);margin:12px 0 2px;font-weight:600;text-transform:uppercase;letter-spacing:.04em}
  .who{display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap}
  .who button{flex:1;min-width:90px;padding:12px 0;border:2px solid var(--line);background:var(--panel);color:var(--ink);border-radius:12px;font-size:17px;font-weight:600;cursor:pointer}
  .who button[aria-pressed=true]{border-color:var(--p);color:var(--p)}
  .panel{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px}
  .row{display:flex;gap:8px;margin-top:10px}
  .row>*{flex:1;min-width:0}
  label{display:block;font-size:13px;color:var(--muted);margin-bottom:4px}
  .mt{margin-top:10px}
  input,select{width:100%;padding:11px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font-size:16px}
  input:focus,select:focus,button:focus-visible{outline:3px solid var(--accent);outline-offset:1px}
  .save{width:100%;margin-top:12px;padding:13px;border:0;border-radius:10px;background:var(--accent);color:var(--accent-ink);font-size:16px;font-weight:600;cursor:pointer}
  .save:disabled{opacity:.6}
  .msg{min-height:20px;font-size:14px;margin-top:8px;color:var(--muted)}
  .msg.pb{color:var(--pb);font-weight:600}
  .msg.err{color:var(--danger)}
  .msg.ok{color:var(--pb)}
  table{width:100%;border-collapse:collapse;font-size:15px}
  th{font-weight:600;color:var(--muted);text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);font-size:13px}
  td{padding:9px 6px;border-bottom:1px solid var(--line);vertical-align:top}
  td.n{white-space:nowrap}
  .wrap{overflow-x:auto}
  .chip{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;vertical-align:middle}
  .del{background:none;border:0;color:var(--muted);font-size:13px;cursor:pointer;padding:0}
  .empty{color:var(--muted);font-size:15px;margin:6px 0}
  svg{width:100%;height:auto;display:block}
  .legend{display:flex;gap:14px;font-size:14px;margin-top:6px;color:var(--muted);flex-wrap:wrap}
  .seg{display:flex;gap:6px}
  .seg button{flex:1;padding:10px 0;border:2px solid var(--line);border-radius:10px;background:var(--panel);color:var(--ink);font-size:16px;font-weight:600;cursor:pointer}
  .seg button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
  .seg.days button{font-size:14px;padding:9px 0}
  .pblurb{font-size:13px;color:var(--muted);margin:6px 0 0}
  .nextup{font-size:13px;margin:8px 0 0}
  .nextup b{color:var(--accent)}
  .inline{display:flex;gap:8px;margin:12px 0 0}
  .inline input{flex:1}
  .inline button,.mini{padding:0 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--ink);cursor:pointer;font-size:14px}
  .mini{padding:6px 10px;border-radius:8px;font-size:13px;margin-left:6px}
  .mini.go{border-color:var(--pb);color:var(--pb)}
  details.buddies{margin:8px 0 0}
  details.buddies summary{cursor:pointer;color:var(--muted);font-size:14px;padding:6px 0;list-style-position:inside}
  details.buddies .panel{margin-top:6px}
  .brow{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--line);font-size:15px}
  .brow:last-child{border-bottom:0}
  .brow .nm{flex:1;min-width:0}
  .brow small{color:var(--muted)}
  .acts{flex:none;white-space:nowrap}
  .sets{display:grid;gap:8px;margin-top:12px}
  .set{display:grid;grid-template-columns:52px 1fr 1fr;gap:8px;align-items:center}
  .set .setn,.set label{font-size:13px;color:var(--muted);margin:0}
  .hint{font-size:13px;color:var(--muted);margin:8px 0 0}
  .steps{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:6px}
  .steps button{width:100%;display:flex;align-items:center;gap:10px;padding:9px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);font-size:15px;text-align:left;cursor:pointer}
  .steps .active button{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
  .tick{flex:none;width:24px;height:24px;border-radius:50%;border:1px solid var(--line);display:grid;place-items:center;font-size:12px;font-weight:600;color:var(--muted)}
  .steps .done .tick{background:var(--pb);border-color:var(--pb);color:#fff}
  .nm{flex:1;min-width:0}
  .steps .nm small{display:block;color:var(--muted);font-size:12px}
  .whos{flex:none}
  .whos .chip{margin:0 0 0 3px}
  .current{margin-top:14px;padding-top:14px;border-top:1px solid var(--line)}
  .stepn{font-size:13px;color:var(--muted)}
  .exname{font-size:20px;font-weight:700;margin:2px 0 4px}
  .swap{margin:2px 0 8px}
  .swap label{margin-bottom:3px}
  .cue{font-size:14px;color:var(--muted);margin:0 0 6px}
  .rxrow{display:flex;justify-content:space-between;align-items:center;gap:10px;margin:0 0 8px;font-size:14px}
  .rxrow b{font-weight:600}
  .howto{flex:none;color:var(--accent);text-decoration:none;font-weight:600;font-size:13px;border:1px solid var(--accent);border-radius:8px;padding:5px 10px;white-space:nowrap}
  .last{font-size:14px;margin:0}
  .nav{display:flex;gap:8px;margin-top:10px}
  .nav button{flex:1;padding:11px;border:1px solid var(--line);border-radius:10px;background:var(--panel);color:var(--ink);font-size:15px;cursor:pointer}
  .nav button:disabled{opacity:.4}
  .finished{margin-top:14px;padding:14px;border-radius:10px;background:var(--bg);font-size:15px}
  .tabbar{position:sticky;top:0;z-index:5;display:flex;gap:4px;margin:12px -16px 4px;padding:8px 16px 0;background:var(--bg);border-bottom:1px solid var(--line)}
  .tabbar button{flex:1;padding:10px 2px 9px;border:0;border-bottom:3px solid transparent;background:none;color:var(--muted);font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap}
  .badge{display:inline-block;font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;background:var(--accent);color:#fff;margin-left:6px;vertical-align:middle}
  .wsum{margin-top:12px}
  .wsum small{color:var(--muted);font-size:11px}
  .pcard{padding:10px 0;border-bottom:1px solid var(--line)}
  .pcard:last-child{border-bottom:0;padding-bottom:0}
  .pname{font-weight:600;font-size:16px}
  .pline{font-size:14px;color:var(--muted);margin-top:2px}
  .pline b{color:var(--ink);font-weight:600}
  .tabbar button[aria-selected=true]{color:var(--accent);border-bottom-color:var(--accent)}
  section.tab>h2:first-child{margin-top:16px}
  [hidden]{display:none !important}
</style>
</head>
<body>
<main>
  <div class="top"><h1>Gym Tracker</h1><div class="me" id="me" hidden><span id="mename"></span><button class="link" id="logout" type="button">Log out</button></div></div>
  <p class="sub">Log weigh-ins and your sets. Buddies see each other's progress.</p>

  <section class="panel" id="auth" hidden>
    <form id="linkf">
      <label for="email">Email</label><input id="email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required>
      <button class="save" type="submit" id="linkbtn">Email me a login link</button>
      <div class="msg" id="linkmsg">No password needed. We'll send a link that signs you in on this device.</div>
    </form>
  </section>

  <section class="panel" id="setup" hidden>
    <h2 style="margin:0 0 4px">Almost there</h2>
    <p class="sub" style="margin-bottom:10px">Pick how you'll appear to your buddies. Signed in as <strong id="setupemail"></strong>.</p>
    <form id="setupf">
      <div class="row" style="margin-top:0">
        <div><label for="rn">Your name</label><input id="rn" maxlength="30" autocomplete="name" required></div>
        <div><label for="ru">Username</label><input id="ru" autocomplete="username" autocapitalize="none" pattern="[A-Za-z0-9_]{3,20}" title="3–20 letters, numbers or underscores" required></div>
      </div>
      <button class="save" type="submit">Save profile</button>
      <div class="msg" id="setupmsg"></div>
    </form>
  </section>

  <div id="app" hidden>
    <div class="who" id="who"></div>
    <details class="buddies" id="buddies">
      <summary id="bsum">Buddies</summary>
      <div class="panel">
        <div id="blist"></div>
        <form class="inline" id="addf"><input id="addu" placeholder="Buddy's username" autocomplete="off" autocapitalize="none"><button type="submit">Send request</button></form>
        <div class="msg" id="bmsg"></div>
      </div>
    </details>

    <nav class="tabbar" id="tabbar" role="tablist" aria-label="Sections">
      <button type="button" data-tab="workout" role="tab" id="tab-workout" aria-controls="panel-workout">Workout</button>
      <button type="button" data-tab="weigh" role="tab" id="tab-weigh" aria-controls="panel-weigh">Weigh in</button>
      <button type="button" data-tab="progress" role="tab" id="tab-progress" aria-controls="panel-progress">Progress</button>
      <button type="button" data-tab="bests" role="tab" id="tab-bests" aria-controls="panel-bests">Bests</button>
      <button type="button" data-tab="recent" role="tab" id="tab-recent" aria-controls="panel-recent">Recent</button>
    </nav>

    <section class="tab" data-tab="workout" role="tabpanel" id="panel-workout" aria-labelledby="tab-workout">
    <h2>Today's workout</h2>
    <div class="panel">
      <div class="row" style="margin-top:0">
        <div><label for="ldate">Date</label><input id="ldate" type="date"></div>
        <div><label>Program</label><div class="seg" id="psel"></div></div>
      </div>
      <p class="pblurb" id="pblurb"></p>
      <label class="mt">Today's day</label>
      <div class="seg days" id="wsel"></div>
      <p class="nextup" id="nextup"></p>
      <ol class="steps" id="steps" aria-label="Exercises in this workout"></ol>
      <div class="current" id="entry">
        <div class="stepn" id="stepn"></div>
        <div class="exname" id="exname"></div>
        <div class="swap" id="swap" hidden><label for="variant">Equipment / variation</label><select id="variant"></select></div>
        <p class="cue" id="cue"></p>
        <div class="rxrow"><span id="rx"></span><a class="howto" id="howto" href="#" target="_blank" rel="noopener">▶ Watch how to do it</a></div>
        <p class="last" id="last"></p>
        <div class="sets" id="sets"></div>
        <p class="hint">Use 0 lbs for bodyweight. Leave a set blank to skip it. Rows match the recommended sets and prefill from last time. After saving, tap the next person: their own last numbers load if they have any, otherwise yours carry over. Saving again replaces that person's sets for this exercise today.</p>
        <button class="save" id="liftsave" type="button">Save sets</button>
        <div class="msg" id="liftmsg"></div>
        <div class="nav"><button type="button" id="prev">← Back</button><button type="button" id="next">Next exercise →</button></div>
      </div>
      <div class="finished" id="finished" hidden></div>
    </div>
    </section>

    <section class="tab" data-tab="weigh" role="tabpanel" id="panel-weigh" aria-labelledby="tab-weigh" hidden>
    <h2>Weigh in</h2>
    <div class="panel">
      <div class="row" style="margin-top:0">
        <div><label for="wdate">Date</label><input id="wdate" type="date"></div>
        <div><label for="wlbs">Weight (lbs)</label><input id="wlbs" type="number" inputmode="decimal" min="50" step="0.1"></div>
      </div>
      <button class="save" id="wsave" type="button">Save weigh-in</button>
      <div class="msg" id="wmsg"></div>
    </div>

    <h2>Weight over time</h2>
    <div class="panel" id="chart"><p class="empty">No weigh-ins yet. The chart appears after the first one.</p></div>
    </section>

    <section class="tab" data-tab="progress" role="tabpanel" id="panel-progress" aria-labelledby="tab-progress" hidden>
    <h2>Progress</h2>
    <div class="panel" id="progress"></div>
    </section>

    <section class="tab" data-tab="bests" role="tabpanel" id="panel-bests" aria-labelledby="tab-bests" hidden>
    <h2>Personal bests</h2>
    <div class="panel wrap" id="pbs"></div>
    </section>

    <section class="tab" data-tab="recent" role="tabpanel" id="panel-recent" aria-labelledby="tab-recent" hidden>
    <h2>Recent sets</h2>
    <div class="panel wrap" id="recent"></div>
    </section>
  </div>
</main>

<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/dist/umd/supabase.min.js" integrity="sha384-dl/4LkSyQ4uEucc48NM6VDZLAjLLq9yMzZ5JLXumBq7Ld33XBof73hseOqPhO89+" crossorigin="anonymous"></script>
<script>
(() => {
  const SB = __SB_CONFIG__;
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let data = null, me = null, person = null, savedPersonId = null;
  let program = "fullbody", workout = "A", step = 0, firstLoad = true;

  // The phone's local calendar date (toISOString would give the UTC date).
  const localDate = (d = new Date()) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  let today = localDate();
  $("ldate").value = today; $("wdate").value = today;
  try {
    savedPersonId = localStorage.getItem("gt_person") || null;
    const sp = localStorage.getItem("gt_program"); if (sp) program = sp;
    const sw = localStorage.getItem("gt_workout"); if (sw) workout = sw;
    const s = localStorage.getItem("gt_step") || "";
    if (s.startsWith(today + ":")) step = Number(s.slice(today.length + 1)) || 0;
  } catch {}

  if (!SB.url || !SB.anonKey || !window.supabase) {
    document.querySelector("main").insertAdjacentHTML("afterbegin", '<p class="msg err">Sign-in isn\\'t configured yet. Add the Supabase settings to the Worker and redeploy.</p>');
    return;
  }
  // Implicit flow so the emailed link works even when it opens in a different browser than the one that requested it.
  const supa = window.supabase.createClient(SB.url, SB.anonKey, { auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

  // ----- tabs -----
  let tab = "workout";
  try { const t = localStorage.getItem("gt_tab"); if (["workout", "weigh", "progress", "bests", "recent"].includes(t)) tab = t; } catch {}
  function showTab(t) {
    tab = t;
    [...document.querySelectorAll("section.tab")].forEach(sec => sec.hidden = sec.dataset.tab !== t);
    [...$("tabbar").children].forEach(b => { b.setAttribute("aria-selected", b.dataset.tab === t); b.tabIndex = b.dataset.tab === t ? 0 : -1; });
    try { localStorage.setItem("gt_tab", t); } catch {}
  }
  [...$("tabbar").children].forEach(b => b.onclick = () => showTab(b.dataset.tab));
  $("tabbar").onkeydown = e => {
    const bs = [...$("tabbar").children], i = bs.findIndex(b => b.dataset.tab === tab);
    const j = e.key === "ArrowRight" ? (i + 1) % bs.length : e.key === "ArrowLeft" ? (i + bs.length - 1) % bs.length : e.key === "Home" ? 0 : e.key === "End" ? bs.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault(); showTab(bs[j].dataset.tab); bs[j].focus();
  };
  showTab(tab);

  // ----- screens -----
  function show(which) {
    $("auth").hidden = which !== "auth"; $("setup").hidden = which !== "setup"; $("app").hidden = which !== "app";
    $("me").hidden = which === "auth";
    if (which !== "app") { data = null; }
  }

  async function token() { const { data: d } = await supa.auth.getSession(); return d && d.session ? d.session.access_token : null; }
  async function api(path, opts = {}) {
    const t = await token(); if (!t) { show("auth"); throw new Error("Please sign in"); }
    const headers = { authorization: "Bearer " + t, ...(opts.body ? { "content-type": "application/json" } : {}) };
    const r = await fetch("/api/" + path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: "no-store" });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { show("auth"); throw new Error("Please sign in again"); }
    if (!r.ok) throw new Error(j.error || "Request failed");
    return j;
  }
  const post = (path, body) => api(path, { method: "POST", body: body || {} });

  $("linkf").onsubmit = async e => {
    e.preventDefault(); const m = $("linkmsg"); m.className = "msg"; m.textContent = "Sending…"; $("linkbtn").disabled = true;
    const email = $("email").value.trim().toLowerCase();
    const { error } = await supa.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + "/" } });
    $("linkbtn").disabled = false;
    if (error) { m.className = "msg err"; m.textContent = error.message; return; }
    m.className = "msg ok"; m.textContent = "Link sent to " + email + ". Open it on this device to sign in. Check spam if it doesn't arrive within a minute.";
  };

  $("setupf").onsubmit = async e => {
    e.preventDefault(); const m = $("setupmsg"); m.className = "msg"; m.textContent = "Saving…";
    try { await post("profile", { name: $("rn").value, username: $("ru").value }); m.textContent = ""; firstLoad = true; await boot(); }
    catch (err) { m.className = "msg err"; m.textContent = err.message; }
  };

  $("logout").onclick = async () => { try { await supa.auth.signOut(); } catch {} show("auth"); };

  // Startup and the INITIAL_SESSION auth event both ask to boot; share one run between them.
  let booting = null;
  function boot() { return booting || (booting = doBoot().finally(() => { booting = null; })); }
  async function doBoot() {
    const t = await token();
    if (!t) { show("auth"); return; }
    let who;
    try { who = await api("me"); } catch { return; }
    if (!who.user) { show("auth"); return; }
    if (!who.profile) { $("setupemail").textContent = who.user.email; $("mename").textContent = who.user.email; show("setup"); return; }
    await load();
  }

  supa.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_IN" || event === "INITIAL_SESSION") { if (!data) boot(); }
    if (event === "SIGNED_OUT") show("auth");
  });

  // ----- data -----
  const people = () => data.people;
  const byId = id => people().find(u => u.id === id);

  async function load() {
    data = await api("data"); me = data.user;
    person = byId(person ? person.id : savedPersonId) || people()[0];
    show("app");
    $("mename").innerHTML = esc(me.name) + " · @" + esc(me.username) + (data.trainer ? '<span class="badge">Trainer</span>' : "");
    renderWho(); renderBuddies(); renderChart(); renderProgress(); renderPBs(); renderRecent();
    if (firstLoad) { firstLoad = false; go(step); } else renderFlow();
  }

  function renderWho() {
    $("who").innerHTML = people().map(u => '<button type="button" data-id="' + u.id + '" style="--p:' + u.color + '" aria-pressed="' + (u.id === person.id) + '">' + esc(u.name) + "</button>").join("");
    [...$("who").children].forEach(b => b.onclick = () => {
      person = byId(b.dataset.id);
      try { localStorage.setItem("gt_person", person.id); } catch {}
      $("liftmsg").className = "msg"; $("liftmsg").textContent = "";
      renderWho();
      const ex = EX()[step];
      if (ex && (setsToday(person, ex).length || lastTime(person, ex))) fillFromHistory();
      renderFlow();
    });
  }

  // ----- buddies -----
  const brow = (u, actions) => '<div class="brow"><i class="chip" style="background:' + u.color + '"></i><span class="nm">' + esc(u.name) + ' <small>@' + esc(u.username) + '</small></span><span class="acts">' + actions + "</span></div>";
  function renderBuddies() {
    const f = data.friends; let h = "";
    if (f.incoming.length) h += "<h3>Requests for you</h3>" + f.incoming.map(u => brow(u, '<button class="mini go" type="button" data-a="accept" data-id="' + u.fid + '">Accept</button><button class="mini" type="button" data-a="remove" data-id="' + u.fid + '">Decline</button>')).join("");
    h += "<h3>Your buddies</h3>" + (f.accepted.length ? f.accepted.map(u => brow(u, '<button class="mini" type="button" data-a="remove" data-id="' + u.fid + '">Remove</button>')).join("") : '<p class="empty">No buddies yet. Once they have signed in and set up a profile, send a request with their username below.</p>');
    if (f.outgoing.length) h += "<h3>Waiting on</h3>" + f.outgoing.map(u => brow(u, '<button class="mini" type="button" data-a="remove" data-id="' + u.fid + '">Cancel</button>')).join("");
    $("blist").innerHTML = h;
    const n = f.incoming.length;
    $("bsum").textContent = "Buddies (" + f.accepted.length + ")" + (n ? " · " + n + " request" + (n > 1 ? "s" : "") + " waiting" : "") + " · @" + me.username;
    if (n) $("buddies").open = true;
    [...$("blist").querySelectorAll("button")].forEach(b => b.onclick = async () => {
      const m = $("bmsg"); m.className = "msg"; m.textContent = "";
      try { await post("friends/" + b.dataset.a, { id: Number(b.dataset.id) }); await load(); }
      catch (e) { m.className = "msg err"; m.textContent = e.message; }
    });
  }
  $("addf").onsubmit = async e => {
    e.preventDefault(); const m = $("bmsg"); m.className = "msg"; m.textContent = "Sending…";
    try { const r = await post("friends/request", { username: $("addu").value }); $("addu").value = ""; await load(); m.textContent = r.message || "Request sent."; }
    catch (err) { m.className = "msg err"; m.textContent = err.message; }
  };

  // ----- guided workout -----
  const PROG = () => data.programs[program] || (program = "fullbody", data.programs.fullbody);
  const DAYS = () => Object.keys(PROG().days);
  const SLOTS = () => { if (!PROG().days[workout]) workout = DAYS()[0]; return PROG().days[workout].map(x => Array.isArray(x) ? x : [x]); };
  const varKey = (p, slot) => "gt_var:" + p.id + ":" + slot[0];
  // Which variation to show for a slot: the one this person picked on this phone, else the one they logged most recently, else the default.
  function chosen(p, slot) {
    if (slot.length === 1) return slot[0];
    let pick = null; try { pick = localStorage.getItem(varKey(p, slot)); } catch {}
    if (pick && slot.includes(pick)) return pick;
    const recent = data.lifts.find(l => l.user_id === p.id && slot.includes(l.exercise));
    return recent ? recent.exercise : slot[0];
  }
  const EX = () => SLOTS().map(slot => chosen(person, slot));
  function lastSession(p) {
    const days = DAYS(), d = $("ldate").value;
    const l = data.lifts.find(x => x.user_id === p.id && x.date < d && days.includes(x.workout));
    return l ? { day: l.workout, date: l.date, next: days[(days.indexOf(l.workout) + 1) % days.length] } : null;
  }
  const fmt = ss => ss.map(x => x.weight + "×" + x.reps).join(", ");
  function setsToday(p, ex) { const d = $("ldate").value; return data.lifts.filter(l => l.user_id === p.id && l.exercise === ex && l.date === d).sort((a, b) => a.id - b.id); }
  function lastTime(p, ex) {
    const d = $("ldate").value, prior = data.lifts.filter(l => l.user_id === p.id && l.exercise === ex && l.date < d);
    if (!prior.length) return null;
    const date = prior[0].date;
    return { date, sets: prior.filter(l => l.date === date).sort((a, b) => a.id - b.id) };
  }
  function remember() { try { localStorage.setItem("gt_program", program); localStorage.setItem("gt_workout", workout); localStorage.setItem("gt_step", today + ":" + step); } catch {} }
  const setRows = () => [...document.querySelectorAll("#sets .set")].filter(r => r.querySelector(".sw"));

  const rxFor = ex => (data.rx || {})[ex] || data.rxDefault || { sets: 4, reps: "10–12", target: 10 };
  function buildSetRows(n) {
    let h = '<div class="set"><span></span><label>Weight (lbs)</label><label>Reps or seconds</label></div>';
    for (let i = 1; i <= n; i++) h += '<div class="set"><span class="setn">Set ' + i + '</span><input class="sw" type="number" inputmode="decimal" min="0" step="2.5" aria-label="Set ' + i + ' weight"><input class="sr" type="number" inputmode="numeric" min="1" aria-label="Set ' + i + ' reps"></div>';
    $("sets").innerHTML = h;
  }
  function fillFromHistory() {
    const ex = EX()[step]; if (!ex) return;
    const mine = setsToday(person, ex), lt = lastTime(person, ex), rx = rxFor(ex);
    const src = mine.length ? mine : (lt ? lt.sets : []);
    buildSetRows(Math.max(rx.sets, src.length));
    setRows().forEach((r, i) => { r.querySelector(".sw").value = src[i] ? src[i].weight : ""; r.querySelector(".sr").value = src[i] ? src[i].reps : (src.length ? "" : rx.target); });
  }

  function go(i) {
    step = Math.max(0, Math.min(i, EX().length));
    fillFromHistory();
    $("liftmsg").className = "msg"; $("liftmsg").textContent = "";
    renderFlow();
    if (step < EX().length && tab === "workout") $("entry").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function renderSelectors() {
    $("psel").innerHTML = Object.entries(data.programs).map(([k, p]) => '<button type="button" data-p="' + k + '" aria-pressed="' + (k === program) + '">' + esc(p.name) + "</button>").join("");
    [...$("psel").children].forEach(b => b.onclick = () => { if (program !== b.dataset.p) { program = b.dataset.p; const ls = lastSession(person); workout = ls ? ls.next : DAYS()[0]; go(0); } });
    $("pblurb").textContent = PROG().blurb;
    $("wsel").innerHTML = DAYS().map(d => '<button type="button" data-w="' + d + '" aria-pressed="' + (d === workout) + '">' + esc(d) + "</button>").join("");
    [...$("wsel").children].forEach(b => b.onclick = () => { if (workout !== b.dataset.w) { workout = b.dataset.w; go(0); } });
    const ls = lastSession(person);
    $("nextup").innerHTML = ls ? esc(person.name) + " last did <b>" + esc(ls.day) + "</b> on " + ls.date + ". Next up: <b>" + esc(ls.next) + "</b>." : "No " + esc(PROG().name.toLowerCase()) + " sessions logged yet for " + esc(person.name) + ". Start with <b>" + esc(DAYS()[0]) + "</b>.";
  }

  function renderFlow() {
    const ex = EX(), n = ex.length;
    renderSelectors();
    if (step > n) step = n;
    $("steps").innerHTML = ex.map((e, i) => {
      const mine = setsToday(person, e);
      const who = people().filter(p => setsToday(p, e).length).map(p => '<i class="chip" style="background:' + p.color + '" title="' + esc(p.name) + '"></i>').join("");
      return '<li class="' + (i === step ? "active" : "") + (mine.length ? " done" : "") + '"><button type="button" data-i="' + i + '" aria-current="' + (i === step) + '"><span class="tick">' + (mine.length ? "✓" : i + 1) + '</span><span class="nm">' + e + (mine.length ? "<small>" + fmt(mine) + "</small>" : "") + '</span><span class="whos">' + who + "</span></button></li>";
    }).join("");
    [...$("steps").querySelectorAll("button")].forEach(b => b.onclick = () => go(Number(b.dataset.i)));
    const done = step >= n;
    $("entry").hidden = done; $("finished").hidden = !done;
    if (done) {
      const count = ex.filter(e => setsToday(person, e).length).length;
      $("finished").innerHTML = "<strong>Workout " + workout + " done.</strong> " + esc(person.name) + " logged " + count + " of " + n + " exercises today. Tap any exercise above to add or fix sets.";
    } else {
      $("stepn").textContent = "Exercise " + (step + 1) + " of " + n;
      $("exname").textContent = ex[step];
      const slot = SLOTS()[step];
      $("swap").hidden = slot.length < 2;
      if (slot.length > 1) $("variant").innerHTML = slot.map(v => "<option" + (v === ex[step] ? " selected" : "") + ">" + esc(v) + "</option>").join("");
      $("cue").textContent = (data.cues || {})[ex[step]] || "";
      const rx = rxFor(ex[step]);
      $("rx").innerHTML = "Recommended: <b>" + rx.sets + " sets × " + esc(rx.reps) + "</b>";
      $("howto").href = "https://www.youtube.com/results?search_query=" + encodeURIComponent("how to do " + ex[step].split(" (")[0] + " proper form");
      const lt = lastTime(person, ex[step]), mine = setsToday(person, ex[step]);
      $("last").textContent = mine.length ? person.name + " today: " + fmt(mine) : lt ? person.name + " last time (" + lt.date + "): " + fmt(lt.sets) : "First time logging this one for " + person.name + ".";
      $("next").textContent = step === n - 1 ? "Finish workout ✓" : "Next exercise →";
      $("prev").disabled = step === 0;
    }
    remember();
  }
  // Phones keep the tab open for days. When the app comes back on a new calendar day, move the
  // date boxes that still show the old day to today, start the workout from the top and refresh.
  // A date someone picked on purpose is left alone.
  function rollDate() {
    const now = localDate(); if (now === today) return;
    if ($("ldate").value === today) $("ldate").value = now;
    if ($("wdate").value === today) $("wdate").value = now;
    today = now; step = 0;
    if (data) load().then(() => go(0)).catch(() => {});
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) rollDate(); });
  window.addEventListener("pageshow", rollDate);
  window.addEventListener("focus", rollDate);

  $("next").onclick = () => go(step + 1);
  $("prev").onclick = () => go(step - 1);
  $("ldate").onchange = () => go(step);
  $("variant").onchange = () => { try { localStorage.setItem(varKey(person, SLOTS()[step]), $("variant").value); } catch {} go(step); };

  function bestFor(p, ex, skipDate) {
    return data.lifts.filter(l => l.user_id === p.id && l.exercise === ex && l.date !== skipDate).sort((a, b) => b.weight - a.weight || b.reps - a.reps)[0];
  }

  $("liftsave").onclick = async () => {
    const sets = setRows()
      .map(r => ({ weight: r.querySelector(".sw").value.trim(), reps: r.querySelector(".sr").value.trim() }))
      .filter(x => x.weight !== "" || x.reps !== "");
    const body = { for: person.id, date: $("ldate").value, workout, exercise: EX()[step], sets };
    if (!body.exercise) return;
    const prev = bestFor(person, body.exercise, body.date); // today's sets for it are about to be replaced
    const m = $("liftmsg"); m.className = "msg"; m.textContent = "Saving…"; $("liftsave").disabled = true;
    try {
      const r = await post("lifts", body); await load();
      const isPB = sets.some(x => { const w = Number(x.weight), rp = Number(x.reps); return !prev || w > prev.weight || (w === prev.weight && rp > prev.reps); });
      m.className = isPB ? "msg pb" : "msg";
      m.textContent = (isPB ? "New personal best! " : "") + "Saved " + r.saved + (r.saved === 1 ? " set" : " sets") + " for " + person.name + ". Tap the next person to log theirs, or Next exercise.";
    } catch (e) { m.className = "msg err"; m.textContent = e.message; }
    $("liftsave").disabled = false;
  };

  $("wsave").onclick = async () => {
    const m = $("wmsg"); m.className = "msg"; m.textContent = "Saving…"; $("wsave").disabled = true;
    try { await post("weight", { for: person.id, date: $("wdate").value, lbs: Number($("wlbs").value) }); await load(); m.textContent = "Saved for " + person.name + "."; $("wlbs").value = ""; }
    catch (e) { m.className = "msg err"; m.textContent = e.message; }
    $("wsave").disabled = false;
  };

  async function del(kind, ids, n) {
    if (!confirm(n > 1 ? "Delete these " + n + " sets?" : "Delete this entry?")) return;
    try { await api(kind + "?ids=" + ids, { method: "DELETE" }); await load(); } catch (e) { alert(e.message); }
  }
  $("recent").onclick = e => { const b = e.target.closest("button.del"); if (b) del(b.dataset.k, b.dataset.ids, Number(b.dataset.n)); };

  // ----- views -----
  function renderChart() {
    const W = data.weights;
    if (!W.length) { $("chart").innerHTML = '<p class="empty">No weigh-ins yet. The chart appears after the first one.</p>'; return; }
    const dates = [...new Set(W.map(w => w.date))].sort();
    const t0 = Date.parse(dates[0]), span = Date.parse(dates[dates.length - 1]) - t0;
    const xs = d => 40 + (span ? (Date.parse(d) - t0) / span * 540 : 270);
    const lo = Math.min(...W.map(w => w.lbs)) - 3, hi = Math.max(...W.map(w => w.lbs)) + 3;
    const ys = v => 20 + (1 - (v - lo) / (hi - lo)) * 180;
    let svg = '<svg viewBox="0 0 600 240" role="img" aria-label="Body weight over time">';
    [lo, (lo + hi) / 2, hi].forEach(v => { const y = ys(v); svg += '<line x1="40" x2="580" y1="' + y + '" y2="' + y + '" stroke="var(--line)"/><text x="36" y="' + (y + 4) + '" text-anchor="end" font-size="11" fill="var(--muted)">' + Math.round(v) + "</text>"; });
    people().forEach(p => {
      const pts = W.filter(w => w.user_id === p.id); if (!pts.length) return;
      svg += '<polyline fill="none" stroke="' + p.color + '" stroke-width="2.5" points="' + pts.map(w => xs(w.date) + "," + ys(w.lbs)).join(" ") + '"/>';
      pts.forEach(w => svg += '<circle cx="' + xs(w.date) + '" cy="' + ys(w.lbs) + '" r="4" fill="' + p.color + '"/>');
    });
    svg += '<text x="40" y="232" font-size="11" fill="var(--muted)">' + dates[0] + '</text><text x="580" y="232" text-anchor="end" font-size="11" fill="var(--muted)">' + dates[dates.length - 1] + "</text></svg>";
    svg += '<div class="legend">' + people().map(p => { const last = W.filter(w => w.user_id === p.id).slice(-1)[0]; return '<span><i class="chip" style="background:' + p.color + '"></i>' + esc(p.name) + (last ? " " + last.lbs + " lb" : "") + "</span>"; }).join("") + "</div>";
    const rows = people().map(p => {
      const pts = W.filter(w => w.user_id === p.id); if (!pts.length) return "";
      const a = pts[0], b = pts[pts.length - 1];
      return '<tr><td><i class="chip" style="background:' + p.color + '"></i>' + esc(p.name) + '</td><td class="n">' + a.lbs + "<br><small>" + a.date + '</small></td><td class="n">' + b.lbs + "<br><small>" + b.date + '</small></td><td class="n">' + signed(b.lbs - a.lbs) + " lb</td></tr>";
    }).join("");
    svg += '<div class="wrap"><table class="wsum"><tr><th>Who</th><th>Start</th><th>Now</th><th>Change</th></tr>' + rows + "</table></div>";
    $("chart").innerHTML = svg;
  }
  const signed = x => (x > 0 ? "+" : "") + x.toFixed(1);

  // One card per person: body weight start to now, and how consistently they are training.
  function renderProgress() {
    const since = localDate(new Date(Date.now() - 28 * 864e5));
    let h = data.trainer ? '<p class="hint" style="margin:0 0 4px">You are a trainer, so this covers everyone with a profile.</p>' : "";
    for (const p of people()) {
      const W = data.weights.filter(w => w.user_id === p.id);
      const first = W[0], last = W[W.length - 1];
      const dates = [...new Set(data.lifts.filter(l => l.user_id === p.id).map(l => l.date))];
      const recent = dates.filter(d => d >= since).length;
      const lastLift = data.lifts.find(l => l.user_id === p.id);
      let wl = "No weigh-ins yet.";
      if (first && W.length === 1) wl = "Weighed in once: <b>" + first.lbs + " lb</b> on " + first.date + ".";
      else if (first) {
        const d = last.lbs - first.lbs, pct = first.lbs ? d / first.lbs * 100 : 0;
        wl = "<b>" + first.lbs + "</b> → <b>" + last.lbs + " lb</b>, <b>" + signed(d) + " lb</b> (" + signed(pct) + "%) since " + first.date + ". " + W.length + " weigh-ins, latest " + last.date + ".";
      }
      const tl = lastLift
        ? "<b>" + recent + "</b> session" + (recent === 1 ? "" : "s") + " in the last 4 weeks, " + dates.length + " total. Last: <b>" + esc(lastLift.workout) + "</b> on " + lastLift.date + "."
        : "No sets logged yet.";
      h += '<div class="pcard"><div class="pname"><i class="chip" style="background:' + p.color + '"></i>' + esc(p.name) + '</div><div class="pline">' + wl + '</div><div class="pline">' + tl + "</div></div>";
    }
    $("progress").innerHTML = h || '<p class="empty">Nobody here yet.</p>';
  }

  function renderPBs() {
    let h = "<table><tr><th>Exercise</th>" + people().map(p => "<th>" + esc(p.name) + "</th>").join("") + "</tr>";
    const seen = new Set();
    for (const [k, p] of Object.entries(data.programs)) {
      const exs = [];
      for (const slot of Object.values(p.days).flatMap(d => d.map(x => Array.isArray(x) ? x : [x]))) {
        for (const ex of slot) {
          if (seen.has(ex) || (ex !== slot[0] && !people().some(q => bestFor(q, ex)))) continue;
          seen.add(ex); exs.push(ex);
        }
      }
      if (!exs.length) continue;
      h += '<tr><th colspan="' + (people().length + 1) + '">' + esc(p.name) + (k === "split" ? " (extra exercises)" : "") + "</th></tr>";
      for (const ex of exs) {
        h += "<tr><td>" + ex + "</td>" + people().map(q => { const b = bestFor(q, ex); return '<td class="n">' + (b ? b.weight + " × " + b.reps : "–") + "</td>"; }).join("") + "</tr>";
      }
    }
    $("pbs").innerHTML = h + "</table>";
  }

  // Matches the server rule: your own entries, or ones you logged for a buddy.
  const canDelete = row => row.user_id === me.id || row.logged_by === me.id;
  function renderRecent() {
    const groups = [];
    for (const l of data.lifts) {
      const g = groups.find(x => x.d === l.date && x.uid === l.user_id && x.ex === l.exercise);
      if (g) g.sets.push(l); else groups.push({ d: l.date, uid: l.user_id, ex: l.exercise, sets: [l] });
    }
    const L = groups.slice(0, 25), W = data.weights.slice(-10).reverse();
    if (!L.length && !W.length) { $("recent").innerHTML = '<p class="empty">Nothing logged yet.</p>'; return; }
    let h = "<table><tr><th>Date</th><th>Who</th><th>What</th><th></th></tr>";
    const rows = [...L.map(g => { const ss = g.sets.slice().sort((a, b) => a.id - b.id); return { d: g.d, uid: g.uid, t: g.ex + " " + fmt(ss), k: "lift", id: ss[ss.length - 1].id, ids: ss.filter(canDelete).map(x => x.id).join(","), n: ss.filter(canDelete).length }; }),
                  ...W.map(w => ({ d: w.date, uid: w.user_id, t: "Weigh-in " + w.lbs + " lb", k: "weight", id: w.id, ids: canDelete(w) ? String(w.id) : "", n: canDelete(w) ? 1 : 0 }))].sort((a, b) => b.d.localeCompare(a.d) || b.id - a.id).slice(0, 30);
    rows.forEach(r => { const u = byId(r.uid) || { name: "?", color: "var(--muted)" }; h += '<tr><td class="n">' + r.d + '</td><td class="n"><i class="chip" style="background:' + u.color + '"></i>' + esc(u.name) + "</td><td>" + esc(r.t) + "</td><td>" + (r.n ? '<button class="del" type="button" data-k="' + r.k + '" data-ids="' + r.ids + '" data-n="' + r.n + '">Delete</button>' : "") + "</td></tr>"; });
    $("recent").innerHTML = h + "</table>";
  }

  boot().catch(() => { document.querySelector("main").insertAdjacentHTML("afterbegin", '<p class="msg err">Could not reach the server. Try again in a moment.</p>'); });
})();
</script>
</body>
</html>`;

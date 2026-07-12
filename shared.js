const STORAGE_KEY = "operation_countdown_pass";
const TLE_STORAGE_KEY = "operation_countdown_tle";
const TLE_BACKOFF_KEY = "operation_countdown_tle_backoff_until";
const TLE_CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const TLE_BACKOFF_MS = 2 * 60 * 60 * 1000;
const TLE_FETCH_TIMEOUT_MS = 6000;
const BUNDLED_TLE = {
  noradId: 68795,
  name: "ORIGAMISAT-2",
  line1: "1 68795U 26088D   26192.82962449  .00007232  00000-0  45673-3 0  9995",
  line2: "2 68795  97.5087 341.6909 0014356 357.9948   2.1221 15.09277514 12012",
  source: "bundled-satnogs",
  fetchedAt: Date.parse("2026-07-12T07:33:00.832Z")
};
const PASS_SOURCE_CONFIG = {
  noradId: 68795,
  observer: {
    latitude: 35.60130708125208,
    longitude: 139.68443708747725,
    heightKm: 0
  },
  lookbackHours: 6,
  lookaheadHours: 48,
  stepSeconds: 20,
  elevationThresholdDeg: 0
};

function loadScheduleValues() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;

  try {
    return JSON.parse(raw);
  } catch (error) {
    console.warn("Failed to load saved schedule", error);
    return null;
  }
}

function saveScheduleValues(values) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
}

function parseScheduleFromInputs(values) {
  const orderedTimes = buildOrderedDateTimes(values.passDate, [
    values.aosTime,
    values.maxTime,
    values.losTime
  ]);
  const [aos, max, los] = orderedTimes || [];

  if (!values.passDate || !aos || !max || !los) {
    return { ok: false, message: "Enter date, AOS, MAX, and LOS." };
  }

  if (!(aos < max && max < los)) {
    return { ok: false, message: "Use AOS < MAX < LOS order." };
  }

  return { ok: true, data: { aos, max, los, source: values.source || "" } };
}

function buildOrderedDateTimes(dateString, timeStrings) {
  if (!dateString || !Array.isArray(timeStrings) || !timeStrings.length) {
    return null;
  }

  const dates = [];
  let previous = null;

  for (const timeString of timeStrings) {
    const current = buildDateTime(dateString, timeString);
    if (!current) {
      return null;
    }

    while (previous && current <= previous) {
      current.setDate(current.getDate() + 1);
    }

    dates.push(current);
    previous = current;
  }

  return dates;
}

function buildDateTime(dateString, timeString) {
  if (!dateString || !timeString) return null;
  const date = new Date(`${dateString}T${timeString}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
}

function formatRemainingDuration(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
}

function formatClock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatClockWithSeconds(date) {
  return `${formatClock(date)}:${String(date.getSeconds()).padStart(2, "0")}`;
}

function formatDateInput(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatTimeInput(date) {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

function resolveOperationalDate(values) {
  const now = new Date();
  const today = formatDateInput(now);
  const todayTimes = buildOrderedDateTimes(today, [values.aosTime, values.maxTime, values.losTime]);
  const [aosToday, maxToday, losToday] = todayTimes || [];

  if (!aosToday || !maxToday || !losToday) {
    return today;
  }

  if (aosToday < maxToday && maxToday < losToday && now <= losToday) {
    return today;
  }

  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return formatDateInput(tomorrow);
}

function serializeSchedule(schedule) {
  return {
    passDate: formatDateInput(schedule.aos),
    aosTime: formatTimeInput(schedule.aos),
    maxTime: formatTimeInput(schedule.max),
    losTime: formatTimeInput(schedule.los),
    fetchedAt: new Date().toISOString(),
    source: schedule.source || "celestrak"
  };
}

function loadParsedSchedule() {
  const saved = loadScheduleValues();
  if (!saved) return null;

  const parsed = parseScheduleFromInputs(saved);
  return parsed.ok ? parsed.data : null;
}

async function syncScheduleFromNorad(options = {}) {
  const force = Boolean(options.force);
  const referenceTime = options.referenceTime || new Date();
  const currentSchedule = loadParsedSchedule();

  if (!force && currentSchedule && currentSchedule.source !== "fallback" && referenceTime <= currentSchedule.los) {
    return serializeSchedule(currentSchedule);
  }

  let predicted = null;
  try {
    predicted = await fetchRelevantPassSchedule(referenceTime);
  } catch (error) {
    console.warn("Failed to fetch pass schedule; using fallback schedule", error);
    if (currentSchedule && currentSchedule.source !== "fallback") {
      return serializeSchedule(currentSchedule);
    }
    predicted = createFallbackSchedule(referenceTime);
  }

  const serialized = serializeSchedule(predicted);
  saveScheduleValues(serialized);
  return serialized;
}

function createFallbackSchedule(referenceTime = new Date()) {
  const aos = new Date(referenceTime.getTime() + 6 * 60 * 1000);
  const max = new Date(aos.getTime() + 5 * 60 * 1000);
  const los = new Date(aos.getTime() + 10 * 60 * 1000);
  return { aos, max, los, source: "fallback" };
}

async function fetchRelevantPassSchedule(referenceTime = new Date()) {
  if (!window.satellite) {
    throw new Error("satellite.js could not be loaded.");
  }

  const tle = await fetchTleForNorad(PASS_SOURCE_CONFIG.noradId);
  const satrec = window.satellite.twoline2satrec(tle.line1, tle.line2);
  const pass = findRelevantPass({
    satrec,
    observer: PASS_SOURCE_CONFIG.observer,
    referenceTime,
    lookbackHours: PASS_SOURCE_CONFIG.lookbackHours,
    lookaheadHours: PASS_SOURCE_CONFIG.lookaheadHours,
    stepSeconds: PASS_SOURCE_CONFIG.stepSeconds,
    minElevationDeg: PASS_SOURCE_CONFIG.elevationThresholdDeg
  });

  if (!pass) {
    throw new Error("No visible pass was found in the search window.");
  }

  pass.source = tle.source || "celestrak";
  return pass;
}

async function fetchTleForNorad(noradId) {
  const cachedTle = loadCachedTle(noradId);
  if (cachedTle && Date.now() - cachedTle.fetchedAt <= TLE_CACHE_MAX_AGE_MS) {
    return cachedTle;
  }

  try {
    const satnogsTle = await fetchTleFromSatnogs(noradId);
    saveCachedTle(satnogsTle);
    localStorage.removeItem(TLE_BACKOFF_KEY);
    return satnogsTle;
  } catch (error) {
    console.warn("Failed to fetch TLE from SatNOGS", error);
  }

  const backoffUntil = Number(localStorage.getItem(TLE_BACKOFF_KEY) || 0);
  if (backoffUntil > Date.now()) {
    if (cachedTle) return cachedTle;
    return getBundledTle(noradId);
  }

  const url = `https://celestrak.org/NORAD/elements/gp.php?CATNR=${encodeURIComponent(noradId)}&FORMAT=TLE`;
  let response = null;

  try {
    response = await fetchWithTimeout(url, {
      cache: "default",
      timeoutMs: TLE_FETCH_TIMEOUT_MS
    });
  } catch (error) {
    setTleBackoff();
    if (cachedTle) return cachedTle;
    throw error;
  }

  if (!response.ok) {
    setTleBackoff();
    if (cachedTle) return cachedTle;
    return getBundledTle(noradId);
  }

  const text = (await response.text()).trim();
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error("TLE response did not contain two lines.");
  }

  const tle = {
    noradId,
    name: lines.length >= 3 ? lines[0] : "",
    line1: lines.length >= 3 ? lines[1] : lines[0],
    line2: lines.length >= 3 ? lines[2] : lines[1],
    fetchedAt: Date.now()
  };
  saveCachedTle(tle);
  localStorage.removeItem(TLE_BACKOFF_KEY);
  return tle;
}

async function fetchTleFromSatnogs(noradId) {
  const url = `https://db.satnogs.org/api/tle/?norad_cat_id=${encodeURIComponent(noradId)}`;
  const response = await fetchWithTimeout(url, {
    cache: "default",
    timeoutMs: TLE_FETCH_TIMEOUT_MS
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch SatNOGS TLE: ${response.status}`);
  }

  const payload = await response.json();
  const entry = Array.isArray(payload) ? payload[0] : payload;

  if (!entry || !entry.tle1 || !entry.tle2) {
    throw new Error("SatNOGS TLE response did not contain tle1/tle2.");
  }

  return {
    noradId,
    name: String(entry.tle0 || "ORIGAMISAT-2").replace(/^0\s+/, ""),
    line1: entry.tle1,
    line2: entry.tle2,
    source: "satnogs",
    fetchedAt: Date.now()
  };
}

function getBundledTle(noradId) {
  if (Number(noradId) !== Number(BUNDLED_TLE.noradId)) {
    throw new Error(`No bundled TLE for NORAD ${noradId}.`);
  }

  return Object.assign({}, BUNDLED_TLE);
}

async function fetchWithTimeout(url, options = {}) {
  const timeoutMs = options.timeoutMs || TLE_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchOptions = Object.assign({}, options, {
      signal: controller.signal
    });
    delete fetchOptions.timeoutMs;
    return await fetch(url, fetchOptions);
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function loadCachedTle(noradId) {
  const raw = localStorage.getItem(TLE_STORAGE_KEY);
  if (!raw) return null;

  try {
    const tle = JSON.parse(raw);
    if (Number(tle.noradId) !== Number(noradId) || !tle.line1 || !tle.line2) {
      return null;
    }
    return tle;
  } catch (error) {
    console.warn("Failed to load cached TLE", error);
    return null;
  }
}

function saveCachedTle(tle) {
  localStorage.setItem(TLE_STORAGE_KEY, JSON.stringify(tle));
}

function setTleBackoff() {
  localStorage.setItem(TLE_BACKOFF_KEY, String(Date.now() + TLE_BACKOFF_MS));
}

function findRelevantPass(options) {
  const startTime = new Date(options.referenceTime.getTime() - options.lookbackHours * 60 * 60 * 1000);
  const endTime = new Date(options.referenceTime.getTime() + options.lookaheadHours * 60 * 60 * 1000);
  const stepMs = options.stepSeconds * 1000;
  const minElevationDeg = options.minElevationDeg || 0;

  let cursor = startTime;
  let previousElevation = getElevationDegrees(options.satrec, options.observer, cursor);
  let passStartCandidate = previousElevation > minElevationDeg ? new Date(cursor) : null;
  const passes = [];

  while (cursor < endTime) {
    const nextCursor = new Date(Math.min(cursor.getTime() + stepMs, endTime.getTime()));
    const nextElevation = getElevationDegrees(options.satrec, options.observer, nextCursor);

    if (passStartCandidate === null && previousElevation <= minElevationDeg && nextElevation > minElevationDeg) {
      passStartCandidate = refineBoundary({
        satrec: options.satrec,
        observer: options.observer,
        before: cursor,
        after: nextCursor,
        targetInside: true,
        minElevationDeg
      });
    }

    if (passStartCandidate !== null && previousElevation > minElevationDeg && nextElevation <= minElevationDeg) {
      const passEnd = refineBoundary({
        satrec: options.satrec,
        observer: options.observer,
        before: cursor,
        after: nextCursor,
        targetInside: false,
        minElevationDeg
      });

      passes.push(buildPassSummary(options.satrec, options.observer, passStartCandidate, passEnd));
      passStartCandidate = null;
    }

    cursor = nextCursor;
    previousElevation = nextElevation;
  }

  if (passStartCandidate !== null) {
    passes.push(buildPassSummary(options.satrec, options.observer, passStartCandidate, endTime));
  }

  return passes.find((pass) => options.referenceTime <= pass.los) || null;
}

function refineBoundary(options) {
  let left = options.before.getTime();
  let right = options.after.getTime();

  for (let i = 0; i < 28; i += 1) {
    const middle = Math.floor((left + right) / 2);
    const elevation = getElevationDegrees(options.satrec, options.observer, new Date(middle));
    const isInside = elevation > options.minElevationDeg;

    if (isInside === options.targetInside) {
      right = middle;
    } else {
      left = middle;
    }
  }

  return new Date(options.targetInside ? right : left);
}

function buildPassSummary(satrec, observer, aos, los) {
  let max = aos;
  let maxElevation = -Infinity;

  for (let time = aos.getTime(); time <= los.getTime(); time += 1000) {
    const current = new Date(time);
    const elevation = getElevationDegrees(satrec, observer, current);
    if (elevation > maxElevation) {
      max = current;
      maxElevation = elevation;
    }
  }

  const finalElevation = getElevationDegrees(satrec, observer, los);
  if (finalElevation > maxElevation) {
    max = los;
  }

  return { aos, max, los };
}

function getElevationDegrees(satrec, observer, time) {
  const lookAngles = getLookAnglesDegrees(satrec, observer, time);
  return lookAngles ? lookAngles.elevationDeg : -90;
}

function getLookAnglesDegrees(satrec, observer, time) {
  const positionAndVelocity = window.satellite.propagate(satrec, time);
  if (!positionAndVelocity.position) {
    return null;
  }

  const gmst = window.satellite.gstime(time);
  const positionEcf = window.satellite.eciToEcf(positionAndVelocity.position, gmst);
  const observerGd = {
    longitude: window.satellite.degreesToRadians(observer.longitude),
    latitude: window.satellite.degreesToRadians(observer.latitude),
    height: observer.heightKm
  };
  const lookAngles = window.satellite.ecfToLookAngles(observerGd, positionEcf);
  return {
    azimuthDeg: normalizeDegrees(window.satellite.radiansToDegrees(lookAngles.azimuth)),
    elevationDeg: window.satellite.radiansToDegrees(lookAngles.elevation),
    rangeKm: lookAngles.rangeSat
  };
}

async function buildSkyTrajectory(schedule, options = {}) {
  if (!window.satellite) {
    return createFallbackSkyTrajectory(schedule, options.sampleCount || 180);
  }

  try {
    const tle = await fetchTleForNorad(PASS_SOURCE_CONFIG.noradId);
    const satrec = window.satellite.twoline2satrec(tle.line1, tle.line2);
    return samplePassSkyPath({
      satrec,
      observer: PASS_SOURCE_CONFIG.observer,
      schedule,
      sampleCount: options.sampleCount || 180
    });
  } catch (error) {
    console.warn("Failed to build TLE sky trajectory; using fallback sky path", error);
    return createFallbackSkyTrajectory(schedule, options.sampleCount || 180);
  }
}

function createFallbackSkyTrajectory(schedule, sampleCount) {
  const aosMs = schedule.aos.getTime();
  const losMs = schedule.los.getTime();
  const durationMs = Math.max(1, losMs - aosMs);
  const count = Math.max(8, sampleCount || 180);
  const samples = [];

  for (let index = 0; index < count; index += 1) {
    const fraction = index / (count - 1);
    const elevationDeg = Math.max(0, Math.sin(Math.PI * fraction) * 38);
    samples.push({
      time: new Date(aosMs + durationMs * fraction),
      fraction,
      azimuthDeg: normalizeDegrees(250 - 160 * fraction),
      elevationDeg,
      rangeKm: null
    });
  }

  const maxSample = samples.reduce((best, sample) => (
    sample.elevationDeg > best.elevationDeg ? sample : best
  ), samples[0]);

  return {
    samples,
    aos: samples[0],
    max: maxSample,
    los: samples[samples.length - 1],
    maxFraction: maxSample.fraction
  };
}

function samplePassSkyPath(options) {
  const aosMs = options.schedule.aos.getTime();
  const losMs = options.schedule.los.getTime();
  const maxMs = options.schedule.max.getTime();
  const durationMs = Math.max(1, losMs - aosMs);
  const sampleCount = Math.max(8, options.sampleCount || 180);
  const samples = [];

  for (let index = 0; index < sampleCount; index += 1) {
    const fraction = index / (sampleCount - 1);
    const time = new Date(aosMs + durationMs * fraction);
    const lookAngles = getLookAnglesDegrees(options.satrec, options.observer, time);
    if (!lookAngles) continue;

    samples.push({
      time,
      fraction,
      azimuthDeg: lookAngles.azimuthDeg,
      elevationDeg: lookAngles.elevationDeg,
      rangeKm: lookAngles.rangeKm
    });
  }

  return {
    samples,
    aos: getLookAnglesDegrees(options.satrec, options.observer, options.schedule.aos),
    max: getLookAnglesDegrees(options.satrec, options.observer, options.schedule.max),
    los: getLookAnglesDegrees(options.satrec, options.observer, options.schedule.los),
    maxFraction: Math.max(0, Math.min(1, (maxMs - aosMs) / durationMs))
  };
}

function normalizeDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

const markerConfig = [
  { key: "aos", markerId: "markerAos" },
  { key: "max", markerId: "markerMax" },
  { key: "los", markerId: "markerLos" }
];

const SKY_RADIUS = 5.2;
const SKY_TARGET = window.THREE ? new THREE.Vector3(0, 1.6, 0) : null;
const SKY_ORIGIN = window.THREE ? new THREE.Vector3(0, 0, 0) : null;
const SATELLITE_IMAGE_ASPECT = 1.25;
const SATELLITE_SCREEN_HEIGHT_RATIO = 0.135;
const SATELLITE_SCREEN_HEIGHT_MIN = 52;
const SATELLITE_SCREEN_HEIGHT_MAX = 92;
const ANGLE_AZIMUTH_ARC_RADIUS = 1.36;
const ANGLE_ELEVATION_ARC_RADIUS = 1.08;
const ANGLE_AXIS_RADIUS = 1.7;
const ANGLE_LABEL_RADIUS_OFFSET = 0.82;
const REPLAY_DURATION_MS = 12000;
const REPLAY_END_HOLD_MS = 700;
const EARTH_RADIUS = 3.0;
const EARTH_KM = 6371;
const EARTH_SATELLITE_HEIGHT_RATIO = 0.085;
const EARTH_SATELLITE_HEIGHT_MIN = 38;
const EARTH_SATELLITE_HEIGHT_MAX = 68;
const EARTH_ORBIT_SAMPLES = 240;
const EARTH_ORBIT_REFRESH_MS = 5 * 60 * 1000;
const EARTH_DEFAULT_ORBIT_PERIOD_MS = 96 * 60 * 1000;
const ORIGAMISAT_NORAD_ID = 68795;
const EARTH_TEXTURE_ROTATION_Y = -Math.PI / 2;

const displayEls = {
  countdownText: document.getElementById("countdownText"),
  passTimes: document.getElementById("passTimes"),
  timelineTrack: document.getElementById("timelineTrack"),
  skyView: document.querySelector(".sky-view"),
  skyCanvas: document.getElementById("skyCanvas"),
  skyCompass: document.querySelector(".sky-compass"),
  skyCompassLabels: Array.from(document.querySelectorAll(".sky-compass-label")),
  azimuthAngleLabel: document.getElementById("azimuthAngleLabel"),
  elevationAngleLabel: document.getElementById("elevationAngleLabel"),
  replayButton: document.getElementById("replayButton"),
  replayStatus: document.getElementById("replayStatus"),
  replayProgressFill: document.getElementById("replayProgressFill"),
  skyModeButton: document.getElementById("skyModeButton"),
  earthModeButton: document.getElementById("earthModeButton")
};

const skyState = {
  renderer: null,
  scene: null,
  camera: null,
  skyDome: null,
  trackLine: null,
  progressLine: null,
  sightLine: null,
  projectionLine: null,
  azimuthArc: null,
  elevationArc: null,
  northAxisLine: null,
  originMarker: null,
  satellite: null,
  markers: {},
  trackPoints: [],
  trajectory: null,
  trajectoryKey: "",
  loadingKey: "",
  angleLabelPoints: {
    azimuth: null,
    elevation: null
  },
  viewMode: "sky",
  viewYaw: 0,
  viewPitch: 0.16,
  viewDistance: 10,
  drag: null
};

const earthState = {
  group: null,
  earthMesh: null,
  atmosphere: null,
  orbitLine: null,
  satellite: null,
  satrec: null,
  orbitEpochMs: 0,
  loadingOrbit: false
};

let passSchedule = null;
let lastScheduleKey = "";
let isRefreshing = false;
const replayState = {
  isActive: false,
  startedAt: 0
};

initializeDisplay();

function initializeDisplay() {
  initializeSkyView();
  if (displayEls.replayButton) {
    displayEls.replayButton.addEventListener("click", toggleReplay);
  }
  if (displayEls.skyModeButton) {
    displayEls.skyModeButton.addEventListener("click", () => setViewMode("sky"));
  }
  if (displayEls.earthModeButton) {
    displayEls.earthModeButton.addEventListener("click", () => setViewMode("earth"));
  }
  loadSchedule();
  window.addEventListener("storage", loadSchedule);
  window.addEventListener("resize", resizeSkyView);
  window.setInterval(loadSchedule, 500);
  window.setInterval(() => {
    void refreshScheduleIfNeeded();
  }, 15000);
  window.setInterval(updateDisplay, 50);
  void refreshScheduleIfNeeded(true);
  animateSkyView();
  updateDisplay();
}

function loadSchedule() {
  const saved = loadScheduleValues();
  if (!saved) {
    passSchedule = null;
    lastScheduleKey = "";
    stopReplay();
    clearSkyTrajectory();
    return;
  }

  if (saved.source === "fallback") {
    passSchedule = null;
    lastScheduleKey = "";
    stopReplay();
    clearSkyTrajectory();
    return;
  }

  const scheduleKey = JSON.stringify(saved);
  if (scheduleKey === lastScheduleKey && passSchedule) {
    return;
  }

  const parsed = parseScheduleFromInputs(saved);
  passSchedule = parsed.ok ? parsed.data : null;
  lastScheduleKey = parsed.ok ? scheduleKey : "";
  stopReplay();

  if (passSchedule) {
    void ensureSkyTrajectory();
  } else {
    clearSkyTrajectory();
  }
}

async function refreshScheduleIfNeeded(force = false) {
  if (isRefreshing) {
    return;
  }

  const now = new Date();
  if (!force && passSchedule && now <= passSchedule.los) {
    return;
  }

  isRefreshing = true;

  try {
    await syncScheduleFromNorad({ force, referenceTime: now });
    loadSchedule();
    await ensureSkyTrajectory();
  } catch (error) {
    console.error("Failed to refresh display schedule", error);
  } finally {
    isRefreshing = false;
  }
}

function updateDisplay() {
  const now = new Date();
  if (!passSchedule) {
    displayEls.countdownText.textContent = "STANDBY";
    if (displayEls.passTimes) {
      displayEls.passTimes.textContent = "AOS --:--:-- / MAX --:--:-- / LOS --:--:--";
    }
    updateReplayControls(0);
    positionMarkers(null, now);
    updateActiveView(null, now);
    return;
  }

  const phase = getCurrentPhase(now, passSchedule);
  const skyNow = getReplayDisplayTime(now);
  const skyPhase = getCurrentPhase(skyNow, passSchedule);
  displayEls.countdownText.textContent = phase.display;
  if (displayEls.passTimes) {
    displayEls.passTimes.textContent = [
      `AOS ${formatClockWithSeconds(passSchedule.aos)}`,
      `MAX ${formatClockWithSeconds(passSchedule.max)}`,
      `LOS ${formatClockWithSeconds(passSchedule.los)}`
    ].join(" / ");
  }
  updateReplayControls(getReplayFraction());
  positionMarkers(phase, now);
  updateActiveView(skyPhase, skyNow);

  if (phase.target === null) {
    void refreshScheduleIfNeeded();
  }
}

function toggleReplay() {
  if (replayState.isActive) {
    stopReplay();
    updateDisplay();
    return;
  }

  startReplay();
}

function startReplay() {
  if (!passSchedule || !skyState.trajectory || !skyState.trackPoints.length) {
    return;
  }

  replayState.isActive = true;
  replayState.startedAt = performance.now();
  updateReplayControls(0);
  updateDisplay();
}

function stopReplay() {
  if (!replayState.isActive && replayState.startedAt === 0) {
    updateReplayControls(0);
    return;
  }

  replayState.isActive = false;
  replayState.startedAt = 0;
  updateReplayControls(0);
}

function getReplayDisplayTime(liveNow) {
  if (!replayState.isActive || !passSchedule) {
    return liveNow;
  }

  const elapsedMs = performance.now() - replayState.startedAt;
  if (elapsedMs >= REPLAY_DURATION_MS + REPLAY_END_HOLD_MS) {
    stopReplay();
    return liveNow;
  }

  const fraction = Math.min(1, Math.max(0, elapsedMs / REPLAY_DURATION_MS));
  const aosMs = passSchedule.aos.getTime();
  const losMs = passSchedule.los.getTime();
  return new Date(aosMs + (losMs - aosMs) * fraction);
}

function getReplayFraction() {
  if (!replayState.isActive) {
    return 0;
  }

  return Math.min(1, Math.max(0, (performance.now() - replayState.startedAt) / REPLAY_DURATION_MS));
}

function updateReplayControls(fraction) {
  const canReplay = Boolean(passSchedule && skyState.trajectory && skyState.trackPoints.length);

  if (displayEls.replayButton) {
    displayEls.replayButton.disabled = !canReplay;
    displayEls.replayButton.textContent = replayState.isActive ? "LIVE" : "REPLAY";
    displayEls.replayButton.classList.toggle("is-active", replayState.isActive);
  }

  if (displayEls.replayStatus) {
    const progress = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
    displayEls.replayStatus.textContent = replayState.isActive ? `REPLAY ${String(progress).padStart(3, "0")}%` : "LIVE";
  }

  if (displayEls.replayProgressFill) {
    displayEls.replayProgressFill.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
  }
}

function setViewMode(mode) {
  skyState.viewMode = mode === "earth" ? "earth" : "sky";
  if (skyState.viewMode === "earth") {
    skyState.viewDistance = Math.max(skyState.viewDistance, 9.2);
    void ensureEarthOrbit(getReplayDisplayTime(new Date()));
  }
  updateViewModeControls();
  updateModeVisibility();
  updateSkyCamera();
  updateDisplay();
}

function updateViewModeControls() {
  if (displayEls.skyModeButton) {
    displayEls.skyModeButton.classList.toggle("is-active", skyState.viewMode === "sky");
  }
  if (displayEls.earthModeButton) {
    displayEls.earthModeButton.classList.toggle("is-active", skyState.viewMode === "earth");
  }
  if (displayEls.skyView) {
    displayEls.skyView.classList.toggle("is-earth-mode", skyState.viewMode === "earth");
  }
}

function updateActiveView(phase, now) {
  if (skyState.viewMode === "earth") {
    setSkyVisualizationVisible(false);
    updateEarthProgress(now);
    return;
  }

  setEarthVisualizationVisible(false);
  updateSkyProgress(phase, now);
}

function getCurrentPhase(now, schedule) {
  if (now < schedule.aos) {
    return {
      display: `AOS-${formatRemainingDuration(schedule.aos - now)}`,
      target: "aos"
    };
  }

  if (now < schedule.max) {
    return {
      display: `MAX-${formatRemainingDuration(schedule.max - now)}`,
      target: "max"
    };
  }

  if (now < schedule.los) {
    return {
      display: `LOS-${formatRemainingDuration(schedule.los - now)}`,
      target: "los"
    };
  }

  return {
    display: `AOS-${formatRemainingDuration(0)}`,
    target: null
  };
}

function positionMarkers(phase, now) {
  const viewportWidth = displayEls.timelineTrack.clientWidth || window.innerWidth;
  const anchorX = viewportWidth * 0.5;
  const pxPerMinute = Math.max(65, Math.min(118, viewportWidth / 6.8));
  const pxPerMs = pxPerMinute / 60000;

  markerConfig.forEach((marker) => {
    const markerEl = document.getElementById(marker.markerId);
    if (!passSchedule) {
      markerEl.style.left = `${anchorX}px`;
      markerEl.classList.remove("is-past", "is-target");
      markerEl.classList.add("is-hidden");
      return;
    }

    markerEl.classList.remove("is-hidden");
    const eventTime = passSchedule[marker.key].getTime();
    const markerTime = markerEl.querySelector(".marker-time");
    if (markerTime) {
      markerTime.textContent = formatClockWithSeconds(passSchedule[marker.key]);
    }
    const deltaMs = eventTime - now.getTime();
    const snappedDeltaMs = Math.abs(deltaMs) < 1000 ? 0 : deltaMs;
    const x = anchorX + (snappedDeltaMs * pxPerMs);
    const clampedX = Math.max(-70, Math.min(viewportWidth + 70, x));
    markerEl.style.left = `${clampedX}px`;
    markerEl.classList.toggle("is-past", now.getTime() > eventTime);
    markerEl.classList.toggle("is-target", phase && phase.target === marker.key);
  });
}

function initializeSkyView() {
  if (!displayEls.skyCanvas || !window.THREE) {
    return;
  }

  skyState.renderer = new THREE.WebGLRenderer({
    canvas: displayEls.skyCanvas,
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true
  });
  skyState.renderer.setClearColor(0x000000, 0);
  skyState.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  skyState.scene = new THREE.Scene();
  skyState.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 80);
  skyState.skyDome = createSkyDome();
  skyState.scene.add(skyState.skyDome);

  skyState.trackLine = createSkyLine([], new THREE.LineBasicMaterial({
    color: 0xf2eee8,
    transparent: true,
    opacity: 0.72
  }));
  skyState.progressLine = createSkyLine([], new THREE.LineBasicMaterial({
    color: 0xf04d3b,
    transparent: true,
    opacity: 0.95
  }));
  skyState.scene.add(skyState.trackLine);
  skyState.scene.add(skyState.progressLine);

  initializeAngleGuides();
  initializeEarthView();

  skyState.markers.aos = createMarkerMesh(0x88d8ff, 0.075);
  skyState.markers.max = createMarkerMesh(0xfff4b8, 0.095);
  skyState.markers.los = createMarkerMesh(0xff8f7c, 0.075);
  Object.values(skyState.markers).forEach((marker) => {
    marker.visible = false;
    skyState.scene.add(marker);
  });

  skyState.satellite = createSatelliteMesh();
  skyState.satellite.visible = false;
  skyState.scene.add(skyState.satellite);

  displayEls.skyCanvas.addEventListener("pointerdown", startSkyDrag);
  displayEls.skyCanvas.addEventListener("wheel", zoomSkyView, { passive: false });

  updateViewModeControls();
  updateModeVisibility();
  updateSkyCamera();
  resizeSkyView();
}

function createSkyDome() {
  const group = new THREE.Group();
  const softMaterial = new THREE.LineBasicMaterial({
    color: 0xf4eee8,
    transparent: true,
    opacity: 0.18
  });
  const horizonMaterial = new THREE.LineBasicMaterial({
    color: 0xf4eee8,
    transparent: true,
    opacity: 0.42
  });
  const surfaceMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.025,
    side: THREE.BackSide,
    depthWrite: false
  });
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(SKY_RADIUS, 64, 18, 0, Math.PI * 2, 0, Math.PI / 2),
    surfaceMaterial
  );
  group.add(dome);

  group.add(createCircleLine(SKY_RADIUS, 0, horizonMaterial));

  [15, 30, 45, 60, 75].forEach((elevation) => {
    const radians = THREE.MathUtils.degToRad(elevation);
    group.add(createCircleLine(SKY_RADIUS * Math.cos(radians), SKY_RADIUS * Math.sin(radians), softMaterial));
  });

  for (let azimuth = 0; azimuth < 360; azimuth += 30) {
    const points = [];
    for (let elevation = 0; elevation <= 90; elevation += 5) {
      points.push(skyPointFromLookAngles(azimuth, elevation));
    }
    group.add(createSkyLine(points, softMaterial));
  }

  return group;
}

function createCircleLine(radius, y, material) {
  const points = [];
  for (let index = 0; index <= 128; index += 1) {
    const angle = (index / 128) * Math.PI * 2;
    points.push(new THREE.Vector3(Math.cos(angle) * radius, y, Math.sin(angle) * radius));
  }
  return createSkyLine(points, material);
}

function createSkyLine(points, material) {
  const line = new THREE.Line(new THREE.BufferGeometry(), material);
  setLinePoints(line, points);
  return line;
}

function createMarkerMesh(color, radius) {
  return new THREE.Mesh(
    new THREE.SphereGeometry(radius, 20, 12),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
  );
}

function initializeAngleGuides() {
  skyState.sightLine = createAnnotationLine(0x9bdcff, 0.72);
  skyState.projectionLine = createAnnotationLine(0xf2eee8, 0.28);
  skyState.azimuthArc = createAnnotationLine(0x9bdcff, 0.9);
  skyState.elevationArc = createAnnotationLine(0xfff0a8, 0.9);
  skyState.northAxisLine = createAnnotationLine(0x9bdcff, 0.34);
  skyState.originMarker = createMarkerMesh(0x9bdcff, 0.045);
  skyState.originMarker.material.depthTest = false;
  skyState.originMarker.renderOrder = 8;

  [
    skyState.sightLine,
    skyState.projectionLine,
    skyState.azimuthArc,
    skyState.elevationArc,
    skyState.northAxisLine,
    skyState.originMarker
  ].forEach((object) => {
    object.visible = false;
    skyState.scene.add(object);
  });
}

function createAnnotationLine(color, opacity) {
  const line = createSkyLine([], new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false
  }));
  line.renderOrder = 7;
  return line;
}

function initializeEarthView() {
  earthState.group = new THREE.Group();
  earthState.group.visible = false;
  skyState.scene.add(earthState.group);

  earthState.earthMesh = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_RADIUS, 96, 48),
    createEarthMaterial()
  );
  earthState.earthMesh.rotation.y = EARTH_TEXTURE_ROTATION_Y;
  earthState.group.add(earthState.earthMesh);

  earthState.atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(EARTH_RADIUS * 1.018, 96, 48),
    new THREE.MeshBasicMaterial({
      color: 0x8fd7ff,
      transparent: true,
      opacity: 0.08,
      side: THREE.BackSide,
      depthWrite: false
    })
  );
  earthState.group.add(earthState.atmosphere);

  earthState.group.add(createCircleLine(EARTH_RADIUS * 1.004, 0, new THREE.LineBasicMaterial({
    color: 0x9bdcff,
    transparent: true,
    opacity: 0.18
  })));

  earthState.orbitLine = createSkyLine([], new THREE.LineBasicMaterial({
    color: 0xf04d3b,
    transparent: true,
    opacity: 0.76,
    depthTest: true,
    depthWrite: false
  }));
  earthState.orbitLine.renderOrder = 6;
  earthState.group.add(earthState.orbitLine);

  earthState.satellite = createSatelliteMesh();
  earthState.satellite.material.depthTest = true;
  earthState.satellite.visible = false;
  earthState.group.add(earthState.satellite);
}

function createEarthMaterial() {
  const dayTexture = loadEarthTexture(window.EARTH_DAY_TEXTURE_DATA_URL || "./earth_day.jpg");
  const nightTexture = loadEarthTexture(window.EARTH_NIGHT_TEXTURE_DATA_URL || "./earth_night.jpg");

  return new THREE.ShaderMaterial({
    uniforms: {
      dayMap: { value: dayTexture },
      nightMap: { value: nightTexture },
      sunDirection: { value: new THREE.Vector3(1, 0.2, 0.4).normalize() }
    },
    vertexShader: `
      varying vec2 vMapUv;
      varying vec3 vNormalWorld;
      void main() {
        vMapUv = uv;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D dayMap;
      uniform sampler2D nightMap;
      uniform vec3 sunDirection;
      varying vec2 vMapUv;
      varying vec3 vNormalWorld;

      void main() {
        vec3 n = normalize(vNormalWorld);
        float daylight = smoothstep(-0.16, 0.24, dot(n, normalize(sunDirection)));
        vec3 dayColor = texture2D(dayMap, vMapUv).rgb;
        vec3 nightColor = texture2D(nightMap, vMapUv).rgb;
        vec3 shadowBase = dayColor * 0.08 + nightColor * 1.35;
        float rim = pow(1.0 - max(0.0, dot(n, vec3(0.0, 0.0, 1.0))), 2.0);
        vec3 color = mix(shadowBase, dayColor, daylight) + vec3(0.025, 0.06, 0.08) * rim;
        gl_FragColor = vec4(color, 1.0);
      }
    `
  });
}

function loadEarthTexture(source) {
  const texture = new THREE.TextureLoader().load(source);
  if (THREE.SRGBColorSpace) {
    texture.colorSpace = THREE.SRGBColorSpace;
  }
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = skyState.renderer ? Math.min(8, skyState.renderer.capabilities.getMaxAnisotropy()) : 1;
  return texture;
}

function createSatelliteMesh() {
  const textureSource = window.SATELLITE_IMAGE_DATA_URL || "./assets/satellite.png";
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
    transparent: true,
    alphaTest: 0.02,
    depthTest: false,
    depthWrite: false
  }));
  const texture = new THREE.TextureLoader().load(textureSource, (loadedTexture) => {
    if (THREE.SRGBColorSpace) {
      loadedTexture.colorSpace = THREE.SRGBColorSpace;
    }
    if (loadedTexture.image && loadedTexture.image.height) {
      sprite.userData.aspect = loadedTexture.image.width / loadedTexture.image.height;
    }
    sprite.material.map = loadedTexture;
    sprite.material.needsUpdate = true;
    updateSatelliteScreenScale();
  });
  if (THREE.SRGBColorSpace) {
    texture.colorSpace = THREE.SRGBColorSpace;
  }

  sprite.material.map = texture;
  sprite.material.needsUpdate = true;
  sprite.userData.aspect = SATELLITE_IMAGE_ASPECT;
  sprite.renderOrder = 10;
  return sprite;
}

function resizeSkyView() {
  if (!skyState.renderer || !skyState.camera || !displayEls.skyCanvas) {
    return;
  }

  const bounds = displayEls.skyCanvas.parentElement.getBoundingClientRect();
  const width = Math.max(1, Math.floor(bounds.width));
  const height = Math.max(1, Math.floor(bounds.height));
  const isNarrow = width / height < 0.72;
  skyState.renderer.setSize(width, height, false);
  skyState.camera.fov = isNarrow ? 64 : 42;
  skyState.camera.aspect = width / height;
  skyState.camera.updateProjectionMatrix();
  if (isNarrow) {
    skyState.viewDistance = Math.max(skyState.viewDistance, 18.2);
  }
  updateSkyCamera();
  updateCompassLabels();
}

async function ensureSkyTrajectory() {
  if (!passSchedule || !skyState.renderer || !window.buildSkyTrajectory) {
    return;
  }

  const key = getScheduleKey(passSchedule);
  if (skyState.trajectoryKey === key || skyState.loadingKey === key) {
    return;
  }

  skyState.loadingKey = key;
  try {
    const trajectory = await buildSkyTrajectory(passSchedule, { sampleCount: 220 });
    if (getScheduleKey(passSchedule) !== key) {
      return;
    }
    renderSkyTrajectory(trajectory, key);
  } catch (error) {
    console.error("Failed to build sky trajectory", error);
    clearSkyTrajectory();
  } finally {
    if (skyState.loadingKey === key) {
      skyState.loadingKey = "";
    }
  }
}

function renderSkyTrajectory(trajectory, key) {
  skyState.trajectory = trajectory;
  skyState.trajectoryKey = key;
  skyState.trackPoints = (trajectory.samples || []).map((sample) => (
    skyPointFromLookAngles(sample.azimuthDeg, sample.elevationDeg)
  ));

  setLinePoints(skyState.trackLine, skyState.trackPoints);
  setMarkerFromLookAngles(skyState.markers.aos, trajectory.aos);
  setMarkerFromLookAngles(skyState.markers.max, trajectory.max);
  setMarkerFromLookAngles(skyState.markers.los, trajectory.los);
  updateReplayControls(getReplayFraction());
  updateSkyProgress(null, new Date());
}

function clearSkyTrajectory() {
  skyState.trajectory = null;
  skyState.trajectoryKey = "";
  skyState.trackPoints = [];

  if (skyState.trackLine) setLinePoints(skyState.trackLine, []);
  if (skyState.progressLine) setLinePoints(skyState.progressLine, []);
  if (skyState.satellite) skyState.satellite.visible = false;
  stopReplay();
  setAngleVisualizationVisible(false);
  updateReplayControls(0);
  Object.values(skyState.markers).forEach((marker) => {
    marker.visible = false;
  });
}

function updateModeVisibility() {
  if (skyState.viewMode === "earth") {
    setSkyVisualizationVisible(false);
    setEarthVisualizationVisible(true);
  } else {
    setEarthVisualizationVisible(false);
    setSkyVisualizationVisible(true);
  }
}

function setSkyVisualizationVisible(isVisible) {
  if (skyState.skyDome) skyState.skyDome.visible = isVisible;
  if (skyState.trackLine) skyState.trackLine.visible = isVisible && skyState.trackPoints.length > 1;
  if (skyState.progressLine) skyState.progressLine.visible = isVisible && skyState.progressLine.geometry.attributes.position && skyState.progressLine.geometry.attributes.position.count > 1;
  if (skyState.satellite && !isVisible) skyState.satellite.visible = false;

  Object.values(skyState.markers).forEach((marker) => {
    marker.visible = isVisible && Boolean(marker.userData.hasLookAngles);
  });

  [
    skyState.sightLine,
    skyState.projectionLine,
    skyState.azimuthArc,
    skyState.elevationArc,
    skyState.northAxisLine,
    skyState.originMarker
  ].forEach((object) => {
    if (object) object.visible = false;
  });

  if (!isVisible) {
    if (displayEls.azimuthAngleLabel) displayEls.azimuthAngleLabel.style.opacity = "0";
    if (displayEls.elevationAngleLabel) displayEls.elevationAngleLabel.style.opacity = "0";
    displayEls.skyCompassLabels.forEach((label) => {
      label.style.opacity = "0";
    });
  }
}

function setEarthVisualizationVisible(isVisible) {
  if (earthState.group) {
    earthState.group.visible = isVisible;
  }
  if (!isVisible) {
    setEarthDynamicObjectsVisible(false);
  }
}

function setEarthDynamicObjectsVisible(isVisible) {
  if (earthState.satellite) earthState.satellite.visible = isVisible;
}

function updateSkyProgress(phase, now) {
  if (!passSchedule || !skyState.trajectory || !skyState.trackPoints.length) {
    if (skyState.progressLine) setLinePoints(skyState.progressLine, []);
    if (skyState.satellite) skyState.satellite.visible = false;
    setAngleVisualizationVisible(false);
    return;
  }

  if (skyState.skyDome) skyState.skyDome.visible = true;
  if (skyState.trackLine) skyState.trackLine.visible = skyState.trackPoints.length > 1;
  Object.values(skyState.markers).forEach((marker) => {
    marker.visible = Boolean(marker.userData.hasLookAngles);
  });

  const aosMs = passSchedule.aos.getTime();
  const losMs = passSchedule.los.getTime();
  const fraction = Math.max(0, Math.min(1, (now.getTime() - aosMs) / Math.max(1, losMs - aosMs)));
  const currentPoint = interpolateSkyPoint(skyState.trackPoints, fraction);
  const currentLookAngles = interpolateTrajectorySample(skyState.trajectory.samples || [], fraction);
  const progressPoints = getProgressPoints(skyState.trackPoints, fraction, currentPoint);

  setLinePoints(skyState.progressLine, progressPoints);
  skyState.satellite.position.copy(currentPoint);
  skyState.satellite.visible = true;
  skyState.satellite.lookAt(skyState.camera.position);
  updateSatelliteScreenScale();
  updateAngleVisualization(currentPoint, currentLookAngles);
  setGroupOpacity(skyState.satellite, phase && phase.target ? 1 : 0.55);
}

async function ensureEarthOrbit(referenceTime = new Date()) {
  if (!window.satellite || !earthState.group || earthState.loadingOrbit) {
    return;
  }

  const referenceMs = referenceTime.getTime();
  if (earthState.satrec && Math.abs(referenceMs - earthState.orbitEpochMs) < EARTH_ORBIT_REFRESH_MS) {
    return;
  }

  earthState.loadingOrbit = true;
  try {
    const tle = await fetchTleForNorad(ORIGAMISAT_NORAD_ID);
    earthState.satrec = window.satellite.twoline2satrec(tle.line1, tle.line2);
    earthState.orbitEpochMs = referenceMs;
    renderEarthOrbit(referenceTime);
  } catch (error) {
    console.error("Failed to build earth orbit", error);
  } finally {
    earthState.loadingOrbit = false;
  }
}

function renderEarthOrbit(referenceTime) {
  if (!earthState.satrec || !earthState.orbitLine || !window.satellite) {
    return;
  }

  const periodMs = getOrbitPeriodMs(earthState.satrec);
  const startMs = referenceTime.getTime() - periodMs * 0.5;
  const gmst = window.satellite.gstime(referenceTime);
  const points = [];

  for (let index = 0; index <= EARTH_ORBIT_SAMPLES; index += 1) {
    const time = new Date(startMs + (periodMs * index) / EARTH_ORBIT_SAMPLES);
    const propagated = window.satellite.propagate(earthState.satrec, time);
    if (!propagated.position) {
      continue;
    }
    const ecf = window.satellite.eciToEcf(propagated.position, gmst);
    points.push(earthPointFromEcf(ecf));
  }

  setLinePoints(earthState.orbitLine, points);
}

function updateEarthProgress(now) {
  setEarthVisualizationVisible(true);
  void ensureEarthOrbit(now);

  if (!earthState.satrec || !window.satellite) {
    setEarthDynamicObjectsVisible(false);
    return;
  }

  const state = getEarthSatelliteState(now);
  if (!state) {
    setEarthDynamicObjectsVisible(false);
    return;
  }

  if (earthState.earthMesh && earthState.earthMesh.material && earthState.earthMesh.material.uniforms) {
    earthState.earthMesh.material.uniforms.sunDirection.value.copy(getSunDirectionForEarth(now));
  }

  if (earthState.satellite) {
    earthState.satellite.position.copy(state.position);
    earthState.satellite.visible = true;
    earthState.satellite.lookAt(skyState.camera.position);
    updateSpriteScreenScale(
      earthState.satellite,
      EARTH_SATELLITE_HEIGHT_RATIO,
      EARTH_SATELLITE_HEIGHT_MIN,
      EARTH_SATELLITE_HEIGHT_MAX
    );
  }

}

function getEarthSatelliteState(time) {
  const propagated = window.satellite.propagate(earthState.satrec, time);
  if (!propagated.position) {
    return null;
  }

  const gmst = window.satellite.gstime(time);
  const ecf = window.satellite.eciToEcf(propagated.position, gmst);
  return {
    position: earthPointFromEcf(ecf),
    ecf
  };
}

function earthPointFromEcf(ecf) {
  const scale = EARTH_RADIUS / EARTH_KM;
  return new THREE.Vector3(
    ecf.y * scale,
    ecf.z * scale,
    ecf.x * scale
  );
}

function getOrbitPeriodMs(satrec) {
  return satrec && satrec.no
    ? (2 * Math.PI / satrec.no) * 60 * 1000
    : EARTH_DEFAULT_ORBIT_PERIOD_MS;
}

function getSunDirectionForEarth(time) {
  const days = (time.getTime() - Date.UTC(2000, 0, 1, 12, 0, 0)) / 86400000;
  const meanLongitude = THREE.MathUtils.degToRad(normalizeDisplayDegrees(280.46 + 0.9856474 * days));
  const meanAnomaly = THREE.MathUtils.degToRad(normalizeDisplayDegrees(357.528 + 0.9856003 * days));
  const eclipticLongitude = meanLongitude
    + THREE.MathUtils.degToRad(1.915) * Math.sin(meanAnomaly)
    + THREE.MathUtils.degToRad(0.02) * Math.sin(2 * meanAnomaly);
  const obliquity = THREE.MathUtils.degToRad(23.439 - 0.0000004 * days);
  const rightAscension = Math.atan2(Math.cos(obliquity) * Math.sin(eclipticLongitude), Math.cos(eclipticLongitude));
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(eclipticLongitude));
  const sunEci = {
    x: Math.cos(declination) * Math.cos(rightAscension),
    y: Math.cos(declination) * Math.sin(rightAscension),
    z: Math.sin(declination)
  };
  const sunEcf = window.satellite && window.satellite.eciToEcf
    ? window.satellite.eciToEcf(sunEci, window.satellite.gstime(time))
    : sunEci;
  return earthPointFromEcf(sunEcf).normalize();
}

function getProgressPoints(points, fraction, currentPoint) {
  if (fraction <= 0) {
    return [];
  }

  if (fraction >= 1) {
    return points;
  }

  const exactIndex = fraction * (points.length - 1);
  const floorIndex = Math.floor(exactIndex);
  return points.slice(0, floorIndex + 1).concat(currentPoint);
}

function interpolateSkyPoint(points, fraction) {
  if (!points.length) {
    return new THREE.Vector3();
  }

  if (fraction <= 0) return points[0].clone();
  if (fraction >= 1) return points[points.length - 1].clone();

  const exactIndex = fraction * (points.length - 1);
  const floorIndex = Math.floor(exactIndex);
  const nextIndex = Math.min(points.length - 1, floorIndex + 1);
  const localFraction = exactIndex - floorIndex;
  return points[floorIndex].clone().lerp(points[nextIndex], localFraction);
}

function interpolateTrajectorySample(samples, fraction) {
  if (!samples.length) {
    return null;
  }

  if (fraction <= samples[0].fraction) return samples[0];
  const lastSample = samples[samples.length - 1];
  if (fraction >= lastSample.fraction) return lastSample;

  for (let index = 1; index < samples.length; index += 1) {
    const nextSample = samples[index];
    if (fraction > nextSample.fraction) {
      continue;
    }

    const previousSample = samples[index - 1];
    const span = Math.max(0.000001, nextSample.fraction - previousSample.fraction);
    const localFraction = Math.max(0, Math.min(1, (fraction - previousSample.fraction) / span));
    const previousTime = new Date(previousSample.time).getTime();
    const nextTime = new Date(nextSample.time).getTime();
    return {
      time: new Date(previousTime + (nextTime - previousTime) * localFraction),
      fraction,
      azimuthDeg: interpolateAngleDegrees(previousSample.azimuthDeg, nextSample.azimuthDeg, localFraction),
      elevationDeg: previousSample.elevationDeg + (nextSample.elevationDeg - previousSample.elevationDeg) * localFraction,
      rangeKm: previousSample.rangeKm && nextSample.rangeKm
        ? previousSample.rangeKm + (nextSample.rangeKm - previousSample.rangeKm) * localFraction
        : null
    };
  }

  return lastSample;
}

function interpolateAngleDegrees(fromDeg, toDeg, fraction) {
  const delta = ((toDeg - fromDeg + 540) % 360) - 180;
  return normalizeDisplayDegrees(fromDeg + delta * fraction);
}

function updateAngleVisualization(currentPoint, lookAngles) {
  if (!lookAngles || !skyState.sightLine || !SKY_ORIGIN) {
    setAngleVisualizationVisible(false);
    return;
  }

  const azimuthDeg = normalizeDisplayDegrees(lookAngles.azimuthDeg);
  const elevationDeg = Math.max(0, Math.min(90, lookAngles.elevationDeg));
  const projectionPoint = horizonPointFromAzimuth(azimuthDeg, SKY_RADIUS * Math.cos(THREE.MathUtils.degToRad(elevationDeg)));

  setLinePoints(skyState.sightLine, [SKY_ORIGIN, currentPoint]);
  setLinePoints(skyState.projectionLine, [SKY_ORIGIN, projectionPoint]);
  setLinePoints(skyState.northAxisLine, [SKY_ORIGIN, horizonPointFromAzimuth(0, ANGLE_AXIS_RADIUS)]);
  setLinePoints(skyState.azimuthArc, createAzimuthArcPoints(azimuthDeg, ANGLE_AZIMUTH_ARC_RADIUS));
  setLinePoints(skyState.elevationArc, createElevationArcPoints(azimuthDeg, elevationDeg, ANGLE_ELEVATION_ARC_RADIUS));

  skyState.originMarker.position.copy(SKY_ORIGIN);
  skyState.originMarker.visible = true;
  skyState.angleLabelPoints.azimuth = horizonPointFromAzimuth(
    azimuthDeg * 0.5,
    ANGLE_AZIMUTH_ARC_RADIUS + ANGLE_LABEL_RADIUS_OFFSET
  );
  skyState.angleLabelPoints.elevation = skyPointAtRadius(
    azimuthDeg,
    elevationDeg * 0.5,
    ANGLE_ELEVATION_ARC_RADIUS + ANGLE_LABEL_RADIUS_OFFSET
  );

  if (displayEls.azimuthAngleLabel) {
    displayEls.azimuthAngleLabel.textContent = `AZ ${formatAzimuthAngle(azimuthDeg)}`;
  }
  if (displayEls.elevationAngleLabel) {
    displayEls.elevationAngleLabel.textContent = `EL ${formatElevationAngle(elevationDeg)}`;
  }

  updateAngleLabels();
}

function createAzimuthArcPoints(azimuthDeg, radius) {
  const steps = Math.max(2, Math.ceil(Math.max(1, azimuthDeg) / 4));
  const points = [];
  for (let index = 0; index <= steps; index += 1) {
    points.push(horizonPointFromAzimuth((azimuthDeg * index) / steps, radius));
  }
  return points;
}

function createElevationArcPoints(azimuthDeg, elevationDeg, radius) {
  const steps = Math.max(2, Math.ceil(Math.max(1, elevationDeg) / 3));
  const points = [];
  for (let index = 0; index <= steps; index += 1) {
    points.push(skyPointAtRadius(azimuthDeg, (elevationDeg * index) / steps, radius));
  }
  return points;
}

function horizonPointFromAzimuth(azimuthDeg, radius) {
  return skyPointAtRadius(azimuthDeg, 0, radius);
}

function skyPointAtRadius(azimuthDeg, elevationDeg, radius) {
  const azimuthRad = THREE.MathUtils.degToRad(azimuthDeg);
  const elevationRad = THREE.MathUtils.degToRad(Math.max(0, Math.min(90, elevationDeg)));
  const horizontalRadius = radius * Math.cos(elevationRad);
  return new THREE.Vector3(
    horizontalRadius * Math.sin(azimuthRad),
    radius * Math.sin(elevationRad),
    -horizontalRadius * Math.cos(azimuthRad)
  );
}

function setAngleVisualizationVisible(isVisible) {
  [
    skyState.sightLine,
    skyState.projectionLine,
    skyState.azimuthArc,
    skyState.elevationArc,
    skyState.northAxisLine,
    skyState.originMarker
  ].forEach((object) => {
    if (object) object.visible = isVisible;
  });

  if (!isVisible) {
    skyState.angleLabelPoints.azimuth = null;
    skyState.angleLabelPoints.elevation = null;
    if (displayEls.azimuthAngleLabel) displayEls.azimuthAngleLabel.style.opacity = "0";
    if (displayEls.elevationAngleLabel) displayEls.elevationAngleLabel.style.opacity = "0";
  }
}

function setMarkerFromLookAngles(marker, lookAngles) {
  if (!marker || !lookAngles) {
    if (marker) {
      marker.visible = false;
      marker.userData.hasLookAngles = false;
    }
    return;
  }

  marker.position.copy(skyPointFromLookAngles(lookAngles.azimuthDeg, lookAngles.elevationDeg));
  marker.visible = true;
  marker.userData.hasLookAngles = true;
}

function skyPointFromLookAngles(azimuthDeg, elevationDeg) {
  const azimuthRad = THREE.MathUtils.degToRad(azimuthDeg);
  const elevationRad = THREE.MathUtils.degToRad(Math.max(0, Math.min(90, elevationDeg)));
  const horizontalRadius = SKY_RADIUS * Math.cos(elevationRad);
  return new THREE.Vector3(
    horizontalRadius * Math.sin(azimuthRad),
    SKY_RADIUS * Math.sin(elevationRad),
    -horizontalRadius * Math.cos(azimuthRad)
  );
}

function setLinePoints(line, points) {
  if (!line) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setFromPoints(points);
  line.geometry.dispose();
  line.geometry = geometry;
  line.visible = points.length > 1;
}

function setGroupOpacity(group, opacity) {
  group.traverse((child) => {
    if (child.material) {
      child.material.opacity = opacity;
    }
  });
}

function getScheduleKey(schedule) {
  return [
    schedule.aos.toISOString(),
    schedule.max.toISOString(),
    schedule.los.toISOString()
  ].join("|");
}

function animateSkyView() {
  window.requestAnimationFrame(animateSkyView);
  if (!skyState.renderer || !skyState.scene || !skyState.camera) {
    return;
  }

  if (skyState.satellite && skyState.satellite.visible) {
    updateSatelliteScreenScale();
    skyState.satellite.lookAt(skyState.camera.position);
  }
  if (earthState.satellite && earthState.satellite.visible) {
    updateSpriteScreenScale(
      earthState.satellite,
      EARTH_SATELLITE_HEIGHT_RATIO,
      EARTH_SATELLITE_HEIGHT_MIN,
      EARTH_SATELLITE_HEIGHT_MAX
    );
    earthState.satellite.lookAt(skyState.camera.position);
  }

  updateCompassLabels();
  updateAngleLabels();
  skyState.renderer.render(skyState.scene, skyState.camera);
}

function updateSatelliteScreenScale() {
  updateSpriteScreenScale(
    skyState.satellite,
    SATELLITE_SCREEN_HEIGHT_RATIO,
    SATELLITE_SCREEN_HEIGHT_MIN,
    SATELLITE_SCREEN_HEIGHT_MAX
  );
}

function updateSpriteScreenScale(sprite, screenHeightRatio, minHeightPx, maxHeightPx) {
  if (!sprite || !skyState.camera || !displayEls.skyCanvas || !sprite.visible) {
    return;
  }

  const canvasHeight = Math.max(1, displayEls.skyCanvas.clientHeight);
  const canvasWidth = Math.max(1, displayEls.skyCanvas.clientWidth);
  const targetHeightPx = Math.max(
    minHeightPx,
    Math.min(maxHeightPx, Math.min(canvasWidth, canvasHeight) * screenHeightRatio)
  );
  const cameraSpacePosition = sprite.position.clone().applyMatrix4(skyState.camera.matrixWorldInverse);
  const depth = Math.max(0.1, -cameraSpacePosition.z);
  const visibleHeight = 2 * Math.tan(THREE.MathUtils.degToRad(skyState.camera.fov * 0.5)) * depth;
  const worldHeight = visibleHeight * (targetHeightPx / canvasHeight);
  const aspect = sprite.userData.aspect || SATELLITE_IMAGE_ASPECT;

  sprite.scale.set(worldHeight * aspect, worldHeight, 1);
}

function updateSkyCamera() {
  if (!skyState.camera) {
    return;
  }

  const distance = skyState.viewDistance;
  const pitch = Math.max(-0.18, Math.min(0.72, skyState.viewPitch));
  skyState.viewPitch = pitch;

  skyState.camera.position.set(
    Math.sin(skyState.viewYaw) * Math.cos(pitch) * distance,
    1.2 + Math.sin(pitch) * distance,
    Math.cos(skyState.viewYaw) * Math.cos(pitch) * distance
  );
  skyState.camera.lookAt(skyState.viewMode === "earth" ? SKY_ORIGIN : SKY_TARGET);
  updateCompassLabels();
  updateAngleLabels();
}

function updateCompassLabels() {
  if (skyState.viewMode === "earth") {
    displayEls.skyCompassLabels.forEach((label) => {
      label.style.opacity = "0";
    });
    return;
  }

  if (!displayEls.skyCompass || !displayEls.skyCompassLabels.length || !skyState.camera || !displayEls.skyCanvas) {
    return;
  }

  const width = displayEls.skyCanvas.clientWidth;
  const height = displayEls.skyCanvas.clientHeight;
  if (!width || !height) {
    return;
  }

  displayEls.skyCompassLabels.forEach((label) => {
    const azimuth = Number(label.dataset.azimuth || 0);
    const position = skyPointFromLookAngles(azimuth, 0);
    const projected = position.clone().project(skyState.camera);
    const isBehindCamera = projected.z < -1 || projected.z > 1;
    const x = (projected.x * 0.5 + 0.5) * width;
    const y = (-projected.y * 0.5 + 0.5) * height;
    const padding = 16;

    label.style.left = `${Math.max(padding, Math.min(width - padding, x))}px`;
    label.style.top = `${Math.max(padding, Math.min(height - padding, y))}px`;
    label.style.opacity = isBehindCamera ? "0" : "0.82";
  });
}

function updateAngleLabels() {
  if (skyState.viewMode === "earth") {
    if (displayEls.azimuthAngleLabel) displayEls.azimuthAngleLabel.style.opacity = "0";
    if (displayEls.elevationAngleLabel) displayEls.elevationAngleLabel.style.opacity = "0";
    return;
  }

  updateProjectedLabel(displayEls.azimuthAngleLabel, skyState.angleLabelPoints.azimuth, 16, "0.92", 0, -16);
  updateProjectedLabel(displayEls.elevationAngleLabel, skyState.angleLabelPoints.elevation, 16, "0.92", 0, 18);
}

function updateProjectedLabel(label, position, padding, visibleOpacity, offsetX = 0, offsetY = 0) {
  if (!label || !position || !skyState.camera || !displayEls.skyCanvas) {
    if (label) label.style.opacity = "0";
    return;
  }

  const width = displayEls.skyCanvas.clientWidth;
  const height = displayEls.skyCanvas.clientHeight;
  if (!width || !height) {
    label.style.opacity = "0";
    return;
  }

  const projected = position.clone().project(skyState.camera);
  const isOutsideDepth = projected.z < -1 || projected.z > 1;
  const x = (projected.x * 0.5 + 0.5) * width + offsetX;
  const y = (-projected.y * 0.5 + 0.5) * height + offsetY;

  label.style.left = `${Math.max(padding, Math.min(width - padding, x))}px`;
  label.style.top = `${Math.max(padding, Math.min(height - padding, y))}px`;
  label.style.opacity = isOutsideDepth ? "0" : visibleOpacity;
}

function formatAzimuthAngle(degrees) {
  return `${String(Math.round(normalizeDisplayDegrees(degrees))).padStart(3, "0")}deg`;
}

function formatElevationAngle(degrees) {
  return `${String(Math.round(Math.max(0, Math.min(90, degrees)))).padStart(2, "0")}deg`;
}

function normalizeDisplayDegrees(degrees) {
  return ((degrees % 360) + 360) % 360;
}

function startSkyDrag(event) {
  skyState.drag = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    yaw: skyState.viewYaw,
    pitch: skyState.viewPitch
  };
  displayEls.skyCanvas.setPointerCapture(event.pointerId);
  displayEls.skyCanvas.addEventListener("pointermove", dragSkyView);
  displayEls.skyCanvas.addEventListener("pointerup", stopSkyDrag);
  displayEls.skyCanvas.addEventListener("pointercancel", stopSkyDrag);
}

function dragSkyView(event) {
  if (!skyState.drag || event.pointerId !== skyState.drag.pointerId) {
    return;
  }

  skyState.viewYaw = skyState.drag.yaw - (event.clientX - skyState.drag.x) * 0.006;
  skyState.viewPitch = skyState.drag.pitch + (event.clientY - skyState.drag.y) * 0.004;
  updateSkyCamera();
}

function stopSkyDrag(event) {
  if (skyState.drag && event.pointerId === skyState.drag.pointerId) {
    displayEls.skyCanvas.releasePointerCapture(event.pointerId);
    skyState.drag = null;
  }
  displayEls.skyCanvas.removeEventListener("pointermove", dragSkyView);
  displayEls.skyCanvas.removeEventListener("pointerup", stopSkyDrag);
  displayEls.skyCanvas.removeEventListener("pointercancel", stopSkyDrag);
}

function zoomSkyView(event) {
  event.preventDefault();
  skyState.viewDistance = Math.max(6.8, Math.min(24, skyState.viewDistance + event.deltaY * 0.006));
  updateSkyCamera();
}

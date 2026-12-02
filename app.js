const TAGS = [
  { id: "convention", label: "컨벤션·전시장", color: "#8d42e0" },
  { id: "unique", label: "유니크베뉴", color: "#ff7436" },
  { id: "luxury", label: "특급호텔", color: "#1c1c1e" },
  { id: "hotel", label: "호텔", color: "#5e7194" },
  { id: "resort", label: "리조트", color: "#e07a8c" },
  { id: "training", label: "연수원", color: "#c9843a" },
  { id: "university", label: "대학 시설", color: "#3d8f86" },
  { id: "other", label: "기타 행사장", color: "#9aa0aa" },
];

const DISTANCES = [
  ["", "상관없음"],
  ["1", "1km 이내"],
  ["3", "3km 이내"],
  ["5", "5km 이내"],
  ["10", "10km 이내"],
  ["20", "20km 이내"],
  ["30", "30km 이내"],
  ["50", "50km 이내"],
];

const state = {
  q: "",
  tags: new Set(TAGS.map((tag) => tag.id)),
  city: null,
  radius: 30,
  downtown: "",
  station: "",
  airport: "",
  capMin: "",
  capMax: "",
  areaMin: "",
  areaMax: "",
  roomsMin: "",
  hotelMin: "",
  selected: null,
  limit: 40,
};

let data = null;
let map;
let cluster;
let radiusCircle;
let markerById = new Map();

const $ = (id) => document.getElementById(id);

function displayName(venue) {
  return venue.nameKo || venue.nameEn || "이름 없는 장소";
}

function topicParticle(name) {
  const last = name.charCodeAt(name.length - 1);
  if (last < 0xac00 || last > 0xd7a3) return `${name}은`;
  return `${name}${(last - 0xac00) % 28 ? "은" : "는"}`;
}

function koreanDescription(venue) {
  const text = venue.description || "";
  const hangul = (text.match(/[가-힣]/g) || []).length;
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  if (hangul > 0 && hangul >= latin) return text;
  const place = [venue.city, venue.region].find(Boolean) || "국내";
  const kind = venue.tags.map((tag) => TAGS.find((item) => item.id === tag)?.label).filter(Boolean).join("·");
  const bits = [`${topicParticle(displayName(venue))} ${place}의 ${kind || "행사"} 장소입니다.`];
  if (venue.capacity) bits.push(`한 번에 최대 ${venue.capacity.toLocaleString("ko-KR")}명까지 받을 수 있습니다.`);
  if (venue.areaSqm) bits.push(`시설 면적은 ${venue.areaSqm.toLocaleString("ko-KR")}㎡입니다.`);
  if (venue.meetingRooms) bits.push(`회의·연회 공간은 ${venue.meetingRooms}실입니다.`);
  if (venue.hotelRooms) bits.push(`객실은 ${venue.hotelRooms}실입니다.`);
  return bits.join(" ");
}

function secondaryName() {
  return "";
}

function primaryTag(venue) {
  return TAGS.find((tag) => venue.tags.includes(tag.id)) || TAGS[TAGS.length - 1];
}

function formatPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("02") && digits.length === 9) return digits.replace(/(02)(\d{3})(\d{4})/, "$1-$2-$3");
  if (digits.startsWith("02") && digits.length === 10) return digits.replace(/(02)(\d{4})(\d{4})/, "$1-$2-$3");
  if (digits.length === 11) return digits.replace(/(\d{3})(\d{4})(\d{4})/, "$1-$2-$3");
  if (digits.length === 10) return digits.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3");
  return raw || "";
}

function numberOrBlank(value) {
  if (value === "" || value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function withinNumber(value, min, max) {
  if (min == null && max == null) return true;
  if (value == null) return false;
  if (min != null && value < min) return false;
  if (max != null && value > max) return false;
  return true;
}

function cityDistance(venue) {
  if (!state.city || venue.lat == null) return null;
  return map.distance([venue.lat, venue.lng], [state.city.lat, state.city.lng]) / 1000;
}

function matches(venue) {
  if (!venue.tags.some((tag) => state.tags.has(tag))) return false;
  const query = state.q.trim().toLowerCase().replace(/\s+/g, "");
  if (query) {
    const haystack = [displayName(venue), venue.nameEn, venue.nameKo, venue.region, venue.city, venue.address, venue.gradeLabel]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .replace(/\s+/g, "");
    if (!haystack.includes(query)) return false;
  }
  if (state.city) {
    const km = cityDistance(venue);
    if (km == null || km > state.radius) return false;
  }
  if (state.downtown && (venue.distDowntownKm == null || venue.distDowntownKm > Number(state.downtown))) return false;
  if (state.station && (venue.distStationKm == null || venue.distStationKm > Number(state.station))) return false;
  if (state.airport && (venue.distAirportKm == null || venue.distAirportKm > Number(state.airport))) return false;
  if (!withinNumber(venue.capacity, numberOrBlank(state.capMin), numberOrBlank(state.capMax))) return false;
  if (!withinNumber(venue.areaSqm, numberOrBlank(state.areaMin), numberOrBlank(state.areaMax))) return false;
  if (!withinNumber(venue.meetingRooms, numberOrBlank(state.roomsMin), null)) return false;
  if (!withinNumber(venue.hotelRooms, numberOrBlank(state.hotelMin), null)) return false;
  return true;
}

function sortedMatches() {
  const rows = data.venues.filter(matches);
  rows.sort((a, b) => {
    if (state.city) return (cityDistance(a) ?? 9999) - (cityDistance(b) ?? 9999);
    const capacityOf = (venue) => (venue.capacity == null ? -1 : venue.capacity);
    return capacityOf(b) - capacityOf(a) || displayName(a).localeCompare(displayName(b), "ko");
  });
  return rows;
}

function tagCounts() {
  const counts = Object.fromEntries(TAGS.map((tag) => [tag.id, 0]));
  for (const venue of data.venues) {
    for (const tag of venue.tags) if (counts[tag] != null) counts[tag] += 1;
  }
  return counts;
}

function renderTags() {
  const counts = tagCounts();
  $("tag-list").innerHTML = TAGS.map((tag) => `
    <button type="button" class="tag" data-tag="${tag.id}" aria-pressed="${state.tags.has(tag.id)}">
      <i class="swatch" style="background:${tag.color}"></i>
      <b>${tag.label}</b>
      <span>${counts[tag.id].toLocaleString("ko-KR")}</span>
    </button>
  `).join("");
}

function renderResults() {
  const rows = sortedMatches();
  const shown = rows.slice(0, state.limit);
  $("results-title").textContent = `결과 ${rows.length.toLocaleString("ko-KR")}`;
  const unmapped = rows.filter((venue) => venue.lat == null).length;
  $("results-meta").textContent = unmapped
    ? `지도 핀 ${rows.length - unmapped}곳 · 좌표 미확인 ${unmapped}곳은 목록에만 있습니다.`
    : "조건에 맞는 행사장소입니다.";
  $("result-list").innerHTML = shown.length
    ? shown.map((venue) => cardHtml(venue)).join("")
    : `<p class="empty">현재 필터에 맞는 장소가 없습니다.</p>`;
  const more = $("more");
  more.hidden = shown.length >= rows.length;
  more.textContent = `더 보기 (${(rows.length - shown.length).toLocaleString("ko-KR")})`;
  renderMap(rows);
  renderChips();
  writeUrl();
}

function cardHtml(venue) {
  const tag = primaryTag(venue);
  const bits = [
    venue.region,
    venue.city,
    venue.capacity ? `최대 ${venue.capacity.toLocaleString("ko-KR")}명` : "",
    venue.areaSqm ? `${venue.areaSqm.toLocaleString("ko-KR")}㎡` : "",
    venue.lat == null ? "좌표 미확인" : "",
  ].filter(Boolean);
  return `
    <button type="button" class="card ${state.selected === venue.id ? "active" : ""}" data-id="${venue.id}">
      <h3>${escapeHtml(displayName(venue))}</h3>
      ${secondaryName(venue) ? `<p>${escapeHtml(secondaryName(venue))}</p>` : ""}
      <p>${escapeHtml(bits.join(" · "))}</p>
      <div class="badges"><span class="badge">${tag.label}</span>${venue.gradeLabel ? `<span class="badge">${escapeHtml(venue.gradeLabel)}</span>` : ""}</div>
    </button>
  `;
}

function spreadDuplicates(rows) {
  const groups = new Map();
  for (const venue of rows) {
    const key = `${venue.lat.toFixed(4)},${venue.lng.toFixed(4)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(venue);
  }
  const spots = new Map();
  for (const group of groups.values()) {
    group.forEach((venue, index) => {
      if (group.length === 1) {
        spots.set(venue.id, { lat: venue.lat, lng: venue.lng });
        return;
      }
      const angle = (Math.PI * 2 * index) / group.length;
      spots.set(venue.id, {
        lat: venue.lat + Math.cos(angle) * 0.00018,
        lng: venue.lng + Math.sin(angle) * 0.00022,
      });
    });
  }
  return spots;
}

function renderMap(rows) {
  cluster.clearLayers();
  markerById = new Map();
  const located = rows.filter((venue) => venue.lat != null && venue.lng != null);
  const spots = spreadDuplicates(located);
  for (const venue of located) {
    const tag = primaryTag(venue);
    const spot = spots.get(venue.id);
    const icon = L.divIcon({
      className: "",
      html: `<div class="pin" style="background:${tag.color}"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 16],
      popupAnchor: [0, -14],
    });
    const marker = L.marker([spot.lat, spot.lng], { icon, title: displayName(venue) });
    marker.on("click", () => openVenue(venue.id, false));
    markerById.set(venue.id, marker);
    cluster.addLayer(marker);
  }
  if (state.city) {
    if (!radiusCircle) radiusCircle = L.circle([state.city.lat, state.city.lng], { color: "#ff7436", weight: 1.5, fillColor: "#ff7436", fillOpacity: 0.12 }).addTo(map);
    radiusCircle.setLatLng([state.city.lat, state.city.lng]);
    radiusCircle.setRadius(state.radius * 1000);
    radiusCircle.addTo(map);
  } else if (radiusCircle) {
    map.removeLayer(radiusCircle);
  }
  const note = $("map-note");
  note.textContent = located.length
    ? `지도 ${located.length.toLocaleString("ko-KR")}곳`
    : "이 조건에서는 지도에 찍을 좌표가 없습니다.";
}

function renderChips() {
  const chips = [];
  if (state.q) chips.push(["검색 " + state.q, () => { state.q = ""; $("q").value = ""; }]);
  if (state.city) chips.push([`${cityLabel(state.city)} ${state.radius}km`, () => clearCity()]);
  if (state.tags.size !== TAGS.length) chips.push([`유형 ${state.tags.size}개`, () => { state.tags = new Set(TAGS.map((tag) => tag.id)); }]);
  for (const [key, label] of [["downtown", "도심"], ["station", "철도역"], ["airport", "공항"]]) {
    if (state[key]) chips.push([`${label} ${state[key]}km`, () => { state[key] = ""; $(key).value = ""; }]);
  }
  $("chips").innerHTML = chips.map(([label], index) => `<button type="button" data-chip="${index}">${escapeHtml(label)} ×</button>`).join("");
  $("chips").querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      chips[Number(button.dataset.chip)][1]();
      renderTags();
      renderResults();
    });
  });
}

function cityLabel(city) {
  return city.name.replace(/특별자치시청|특별시청|광역시청|시청|군청/g, "");
}

function openVenue(id, fly = true) {
  const venue = data.venues.find((item) => item.id === id);
  if (!venue) return;
  state.selected = id;
  $("profile").hidden = false;
  $("profile-body").innerHTML = profileHtml(venue);
  renderResults();
  if (fly && venue.lat != null) {
    const marker = markerById.get(id);
    if (marker) cluster.zoomToShowLayer(marker, () => map.panTo([venue.lat, venue.lng]));
    else map.flyTo([venue.lat, venue.lng], Math.max(map.getZoom(), 13), { duration: 0.5 });
  }
}

function profileHtml(venue) {
  const stats = [
    ["최대 수용", venue.capacity ? `${venue.capacity.toLocaleString("ko-KR")}명` : "공개값 없음"],
    ["시설 면적", venue.areaSqm ? `${venue.areaSqm.toLocaleString("ko-KR")}㎡` : "공개값 없음"],
    ["회의실", venue.meetingRooms ? `${venue.meetingRooms}실` : "공개값 없음"],
    ["객실", venue.hotelRooms ? `${venue.hotelRooms}실` : (["hotel", "luxury", "resort"].some((tag) => venue.tags.includes(tag)) ? "공개값 없음" : "해당 없음")],
  ];
  const distances = [
    distanceLine("도심", venue.distDowntownKm, "calculated", cityLabel({ name: venue.cityCenter || "" })),
    distanceLine("철도역", venue.distStationKm, venue.distStationSource, venue.nearestStation),
    distanceLine("공항", venue.distAirportKm, venue.distAirportSource, venue.nearestAirport),
  ].filter(Boolean);
  const access = Object.entries(venue.accessText || {}).map(([key, value]) => `<p><b>${escapeHtml(labelAccess(key))}</b> ${escapeHtml(value)}</p>`);
  const rooms = (venue.rooms || []).slice(0, 30);
  const roomTable = rooms.length ? `
    <h3>회의·연회 공간</h3>
    <div class="scroll"><table class="room-table">
      <thead><tr><th>이름</th><th>㎡</th><th>극장</th><th>교실</th><th>연회</th><th>리셉션</th></tr></thead>
      <tbody>${rooms.map((room) => `<tr><td>${escapeHtml(koreanRoom(room.name))}</td><td>${fmt(room.area)}</td><td>${fmt(room.theatre)}</td><td>${fmt(room.classroom)}</td><td>${fmt(room.banquet)}</td><td>${fmt(room.reception)}</td></tr>`).join("")}</tbody>
    </table></div>` : "";
  const website = safeUrl(venue.website);
  return `
    <p class="muted">${venue.tags.map((tag) => TAGS.find((item) => item.id === tag)?.label).filter(Boolean).join(" · ")}</p>
    <h2>${escapeHtml(displayName(venue))}</h2>
    ${secondaryName(venue) ? `<p>${escapeHtml(secondaryName(venue))}</p>` : ""}
    <div class="badges">${venue.gradeLabel ? `<span class="badge">${escapeHtml(venue.gradeLabel)}</span>` : ""}</div>
    ${koreanDescription(venue) ? `<p style="margin-top:10px;line-height:1.5">${escapeHtml(koreanDescription(venue))}</p>` : ""}
    <div class="stats">${stats.map(([label, value]) => `<div class="stat"><b>${value}</b><span>${label}</span></div>`).join("")}</div>
    <h3>주소·연락</h3>
    <p>${escapeHtml(venue.address || "주소 공개값 없음")}</p>
    ${venue.phone ? `<p>전화 ${escapeHtml(formatPhone(venue.phone))}</p>` : ""}
    ${venue.email ? `<p>이메일 ${escapeHtml(venue.email)}</p>` : ""}
    <h3>거리</h3>
    ${distances.join("") || "<p>거리 정보 없음</p>"}
    ${access.length ? `<h3>운영자가 밝힌 접근</h3>${access.join("")}` : ""}
    ${roomTable}
    ${website ? `<a class="primary-btn" href="${website}" target="_blank" rel="noopener noreferrer">웹사이트로 이동</a>` : ""}
    <p class="muted" style="margin-top:12px">출처: ${escapeHtml((venue.sources || []).join(", ") || "공개 자료")}</p>
  `;
}

function distanceLine(label, km, source, place) {
  if (km == null) return "";
  const how = source === "published" ? "운영 공개 거리" : "직선거리";
  const where = place ? ` · ${place}` : "";
  return `<p>${label} ${km}km <span class="muted">(${how}${escapeHtml(where)})</span></p>`;
}

function labelAccess(key) {
  return { Airport: "공항", Train: "철도", Subway: "지하철", Bus: "버스" }[key] || key;
}

function fmt(value) {
  return value ? Number(value).toLocaleString("ko-KR") : "–";
}

function koreanRoom(name) {
  if (!name || /[가-힣]/.test(name)) return name;
  const words = {
    grand: "그랜드", ballroom: "볼룸", hall: "홀", room: "룸", convention: "컨벤션",
    conference: "컨퍼런스", meeting: "미팅", banquet: "연회", exhibition: "전시",
    auditorium: "오디토리움", theater: "시어터", theatre: "시어터", small: "소",
    medium: "중", large: "대", center: "센터", centre: "센터", studio: "스튜디오",
    foyer: "포이어", lobby: "로비", terrace: "테라스", garden: "가든",
  };
  return name.split(/(\s+|[&/()-])/).map((part) => words[part.toLowerCase()] || part).join("");
}

function safeUrl(url) {
  if (!url) return "";
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return escapeHtml(trimmed);
  if (/^[\w.-]+\.[a-z]{2,}/i.test(trimmed)) return escapeHtml("https://" + trimmed.replace(/^\/+/, ""));
  return "";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function fillDistances() {
  for (const id of ["downtown", "station", "airport"]) {
    $(id).innerHTML = DISTANCES.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
  }
}

function suggestCities() {
  const query = $("city").value.trim();
  const list = $("city-list");
  if (!query) {
    list.hidden = true;
    return;
  }
  const rows = data.cities
    .map((city) => ({ city, label: cityLabel(city) }))
    .filter((row) => row.label.includes(query) || row.city.name.includes(query))
    .slice(0, 8);
  list.hidden = rows.length === 0;
  list.innerHTML = rows.map((row, index) => `<li><button type="button" data-city="${index}">${escapeHtml(row.label)}</button></li>`).join("");
  list.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => chooseCity(rows[Number(button.dataset.city)].city));
  });
}

function chooseCity(city) {
  state.city = city;
  state.limit = 40;
  $("city").value = cityLabel(city);
  $("city-list").hidden = true;
  $("radius-wrap").hidden = false;
  map.flyTo([city.lat, city.lng], state.radius > 80 ? 8 : 10);
  renderResults();
}

function clearCity() {
  state.city = null;
  $("city").value = "";
  $("radius-wrap").hidden = true;
  $("city-list").hidden = true;
}

function readNumbers() {
  state.capMin = $("cap-min").value;
  state.capMax = $("cap-max").value;
  state.areaMin = $("area-min").value;
  state.areaMax = $("area-max").value;
  state.roomsMin = $("rooms-min").value;
  state.hotelMin = $("hotel-min").value;
  state.downtown = $("downtown").value;
  state.station = $("station").value;
  state.airport = $("airport").value;
  state.radius = Number($("radius").value);
  $("radius-label").textContent = `${state.radius}km`;
}

function writeUrl() {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.city) params.set("city", cityLabel(state.city));
  if (state.city) params.set("r", String(state.radius));
  if (state.tags.size !== TAGS.length) params.set("tags", [...state.tags].join(","));
  for (const key of ["downtown", "station", "airport", "capMin", "capMax", "areaMin", "areaMax", "roomsMin", "hotelMin"]) {
    if (state[key]) params.set(key, state[key]);
  }
  if (state.selected) params.set("id", state.selected);
  const next = `${location.pathname}${params.toString() ? "?" + params.toString() : ""}`;
  history.replaceState(null, "", next);
}

function readUrl() {
  const params = new URLSearchParams(location.search);
  state.q = params.get("q") || "";
  $("q").value = state.q;
  const cityName = params.get("city");
  if (cityName) {
    const found = data.cities.find((city) => cityLabel(city) === cityName || city.name.includes(cityName));
    if (found) {
      state.city = found;
      $("city").value = cityLabel(found);
      $("radius-wrap").hidden = false;
    }
  }
  if (params.get("r")) {
    state.radius = Number(params.get("r"));
    $("radius").value = String(state.radius);
  }
  if (params.get("tags")) state.tags = new Set(params.get("tags").split(",").filter(Boolean));
  for (const key of ["downtown", "station", "airport", "capMin", "capMax", "areaMin", "areaMax", "roomsMin", "hotelMin"]) {
    if (params.get(key)) {
      state[key] = params.get(key);
      const field = key === "capMin" ? "cap-min"
        : key === "capMax" ? "cap-max"
        : key === "areaMin" ? "area-min"
        : key === "areaMax" ? "area-max"
        : key === "roomsMin" ? "rooms-min"
        : key === "hotelMin" ? "hotel-min"
        : key;
      if ($(field)) $(field).value = state[key];
    }
  }
  state.selected = params.get("id");
}

function bind() {
  $("q").addEventListener("input", () => {
    state.q = $("q").value;
    state.limit = 40;
    renderResults();
  });
  $("tag-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-tag]");
    if (!button) return;
    const tag = button.dataset.tag;
    if (state.tags.has(tag)) {
      if (state.tags.size === 1) return;
      state.tags.delete(tag);
    } else state.tags.add(tag);
    state.limit = 40;
    renderTags();
    renderResults();
  });
  $("city").addEventListener("input", suggestCities);
  $("radius").addEventListener("input", () => { readNumbers(); renderResults(); });
  for (const id of ["downtown", "station", "airport", "cap-min", "cap-max", "area-min", "area-max", "rooms-min", "hotel-min"]) {
    $(id).addEventListener("input", () => { state.limit = 40; readNumbers(); renderResults(); });
    $(id).addEventListener("change", () => { state.limit = 40; readNumbers(); renderResults(); });
  }
  $("city-clear").addEventListener("click", () => { clearCity(); renderResults(); });
  $("result-list").addEventListener("click", (event) => {
    const card = event.target.closest("[data-id]");
    if (card) openVenue(card.dataset.id, true);
  });
  $("more").addEventListener("click", () => { state.limit += 40; renderResults(); });
  $("profile-close").addEventListener("click", () => { state.selected = null; $("profile").hidden = true; renderResults(); });
  $("reset").addEventListener("click", () => {
    if (!confirm("모든 필터를 초기화할까요?")) return;
    state.q = "";
    state.tags = new Set(TAGS.map((tag) => tag.id));
    clearCity();
    state.radius = 30;
    for (const id of ["downtown", "station", "airport", "cap-min", "cap-max", "area-min", "area-max", "rooms-min", "hotel-min", "q"]) $(id).value = id === "radius" ? "30" : "";
    $("radius").value = "30";
    readNumbers();
    state.selected = null;
    $("profile").hidden = true;
    state.limit = 40;
    renderTags();
    renderResults();
    map.setView([36.35, 127.8], 7);
  });
  $("help-open").addEventListener("click", () => $("help").showModal());
  $("filter-open").addEventListener("click", () => $("filters").classList.add("open"));
  $("filter-close").addEventListener("click", () => $("filters").classList.remove("open"));
  $("apply-mobile").addEventListener("click", () => $("filters").classList.remove("open"));
  $("sheet-grip").addEventListener("click", () => {
    const collapsed = $("results").classList.toggle("collapsed");
    $("sheet-grip").classList.toggle("collapsed", collapsed);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("profile").hidden) {
      state.selected = null;
      $("profile").hidden = true;
    }
  });
}

async function main() {
  fillDistances();
  map = L.map("map", { zoomControl: true, minZoom: 6 }).setView([36.35, 127.8], 7);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a>",
    maxZoom: 19,
  }).addTo(map);
  cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 42 });
  map.addLayer(cluster);
  bind();
  const response = await fetch("data/venues.json", { cache: "no-store" });
  data = await response.json();
  readUrl();
  readNumbers();
  renderTags();
  renderResults();
  if (state.selected) openVenue(state.selected, true);
  else if (state.city) map.flyTo([state.city.lat, state.city.lng], 9);
}

main().catch((error) => {
  $("results-title").textContent = "자료를 열지 못했습니다";
  $("results-meta").textContent = String(error);
});

const BUCKET_URL = document.body.dataset.bucketUrl || "__BUCKET_URL__";
const API_URL = "/api/items";

// ---------- DOM ----------
const authScreen = document.getElementById("auth-screen");
const appContent = document.getElementById("app-content");
const profileBox = document.getElementById("profile-box");
const profileUsername = document.getElementById("profile-username");
const logoutBtn = document.getElementById("logout-btn");

const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");

const itemForm = document.getElementById("item-form");
const formTitle = document.getElementById("form-title");
const itemIdInput = document.getElementById("item-id");
const titleInput = document.getElementById("title");
const categoryInput = document.getElementById("category");
const ratingInput = document.getElementById("rating");
const reviewInput = document.getElementById("review");
const posterFileInput = document.getElementById("poster-file");
const posterFileKeyInput = document.getElementById("poster-file-key");
const posterPreviewBox = document.getElementById("poster-preview-box");
const posterPreviewImg = document.getElementById("poster-preview-img");
const posterPreviewStatus = document.getElementById("poster-preview-status");
const posterEditCropBtn = document.getElementById("poster-edit-crop-btn");
const posterClearBtn = document.getElementById("poster-clear-btn");
const cancelBtn = document.getElementById("cancel-btn");
const submitBtn = document.getElementById("submit-btn");
const itemsList = document.getElementById("items-list");
const refreshBtn = document.getElementById("refresh-btn");

// Crop modal
const cropModal = document.getElementById("crop-modal");
const cropBackdrop = document.getElementById("crop-backdrop");
const cropCloseX = document.getElementById("crop-close-x");
const cropStage = document.getElementById("crop-stage");
const cropImg = document.getElementById("crop-img");
const cropBox = document.getElementById("crop-box");
const cropZoomInput = document.getElementById("crop-zoom");
const cropResetBtn = document.getElementById("crop-reset-btn");
const cropCancelBtn = document.getElementById("crop-cancel-btn");
const cropApplyBtn = document.getElementById("crop-apply-btn");

// ---------- STATE ----------
let currentObjectUrl = null;
let pendingCrop = null; // {x1, y1, x2, y2} нормализованные 0..1
let cropSourceUrl = null;

// Crop geometry state
const CROP_SIZE = 240; // размер квадратной рамки в px
const STAGE_SIZE = 380; // размер stage в px (должен совпадать с CSS)
let cropState = {
  naturalW: 0,
  naturalH: 0,
  zoom: 1,
  tx: 0,
  ty: 0,
  baseScale: 1,
  dragging: false,
  startX: 0,
  startY: 0,
  startTx: 0,
  startTy: 0,
};

// ---------- UTILS ----------
function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function apiFetch(url, options = {}) {
  const opts = { credentials: "include", ...options };
  const res = await fetch(url, opts);
  if (res.status === 401) {
    showAuth();
    throw new Error("Требуется вход");
  }
  return res;
}

// ---------- AUTH UI ----------
function showAuth() {
  authScreen.classList.remove("hidden");
  appContent.classList.add("hidden");
  profileBox.classList.add("hidden");
}

function showApp(username) {
  authScreen.classList.add("hidden");
  appContent.classList.remove("hidden");
  profileBox.classList.remove("hidden");
  profileUsername.textContent = username || "";
  loadItems();
}

async function checkAuth() {
  try {
    const res = await fetch("/api/me", { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      showApp(data.username);
      return true;
    }
  } catch (e) { /* ignore */ }
  showAuth();
  return false;
}

// ---------- AUTH ACTIONS ----------
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("login-username").value.trim();
  const password = document.getElementById("login-password").value;
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      alert("Ошибка входа: " + (data.error || res.status));
      return;
    }
    loginForm.reset();
    showApp(data.username);
  } catch (err) {
    alert("Ошибка сети: " + err.message);
  }
});

registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = document.getElementById("reg-username").value.trim();
  const password = document.getElementById("reg-password").value;
  try {
    const regRes = await fetch("/api/register", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const regData = await regRes.json();
    if (!regRes.ok) {
      alert("Ошибка регистрации: " + (regData.error || regRes.status));
      return;
    }
    const loginRes = await fetch("/api/login", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (loginRes.ok) {
      const loginData = await loginRes.json();
      registerForm.reset();
      showApp(loginData.username);
    } else {
      alert("Аккаунт создан, но войти автоматически не удалось. Войдите вручную.");
      registerForm.reset();
      showAuth();
    }
  } catch (err) {
    alert("Ошибка сети: " + err.message);
  }
});

logoutBtn.addEventListener("click", async () => {
  try {
    await fetch("/api/logout", { method: "POST", credentials: "include" });
  } catch (e) { /* ignore */ }
  resetForm();
  itemsList.innerHTML = "";
  profileUsername.textContent = "";
  showAuth();
});

tabLogin.addEventListener("click", () => {
  tabLogin.classList.add("active");
  tabRegister.classList.remove("active");
  loginForm.classList.remove("hidden");
  registerForm.classList.add("hidden");
});

tabRegister.addEventListener("click", () => {
  tabRegister.classList.add("active");
  tabLogin.classList.remove("active");
  registerForm.classList.remove("hidden");
  loginForm.classList.add("hidden");
});

// ================= CROP MODAL LOGIC =================

function openCropModal(file) {
  const url = URL.createObjectURL(file);
  cropSourceUrl = url;

  const img = new Image();
  img.onload = () => {
    cropState.naturalW = img.naturalWidth;
    cropState.naturalH = img.naturalHeight;
    cropImg.src = url;

    // Сбрасываем позицию/зум
    cropState.zoom = 1;
    cropState.tx = 0;
    cropState.ty = 0;
    cropZoomInput.value = "1";

    // Показываем модалку
    cropModal.classList.remove("hidden");

    // Ждём отрисовки, затем считаем геометрию
    requestAnimationFrame(() => {
      initCropGeometry();
    });
  };
  img.onerror = () => {
    alert("Не удалось открыть изображение");
    URL.revokeObjectURL(url);
    cropSourceUrl = null;
  };
  img.src = url;
}

function getCropBoxRect() {
  const left = (STAGE_SIZE - CROP_SIZE) / 2;
  const top = (STAGE_SIZE - CROP_SIZE) / 2;
  return { left, top, right: left + CROP_SIZE, bottom: top + CROP_SIZE };
}

function initCropGeometry() {
  // Базовый масштаб: чтобы изображение полностью покрывало квадратную рамку при zoom=1
  const baseScale = Math.max(CROP_SIZE / cropState.naturalW, CROP_SIZE / cropState.naturalH);
  cropState.baseScale = baseScale;

  // Настраиваем положение crop-box на сцене
  const box = getCropBoxRect();
  cropBox.style.left = box.left + "px";
  cropBox.style.top = box.top + "px";
  cropBox.style.width = CROP_SIZE + "px";
  cropBox.style.height = CROP_SIZE + "px";

  clampCropOffsets();
  updateCropVisual();
}

function getDisplaySize() {
  const scale = cropState.baseScale * cropState.zoom;
  return {
    w: cropState.naturalW * scale,
    h: cropState.naturalH * scale,
    scale,
  };
}

function clampCropOffsets() {
  const { w, h } = getDisplaySize();
  const box = getCropBoxRect();

  // left картинки = (STAGE_SIZE - w)/2 + tx
  // нужно: left <= box.left  и  left + w >= box.right
  const baseLeft = (STAGE_SIZE - w) / 2;
  const baseTop = (STAGE_SIZE - h) / 2;

  const minTx = box.right - w - baseLeft;
  const maxTx = box.left - baseLeft;
  const minTy = box.bottom - h - baseTop;
  const maxTy = box.top - baseTop;

  cropState.tx = Math.min(maxTx, Math.max(minTx, cropState.tx));
  cropState.ty = Math.min(maxTy, Math.max(minTy, cropState.ty));
}

function updateCropVisual() {
  const { w, h } = getDisplaySize();
  const baseLeft = (STAGE_SIZE - w) / 2;
  const baseTop = (STAGE_SIZE - h) / 2;
  const left = baseLeft + cropState.tx;
  const top = baseTop + cropState.ty;

  cropImg.style.width = w + "px";
  cropImg.style.height = h + "px";
  cropImg.style.transform = `translate(${left}px, ${top}px)`;
}

function computeNormalizedCrop() {
  const { w, h } = getDisplaySize();
  const baseLeft = (STAGE_SIZE - w) / 2;
  const baseTop = (STAGE_SIZE - h) / 2;
  const left = baseLeft + cropState.tx;
  const top = baseTop + cropState.ty;

  const box = getCropBoxRect();

  let x1 = (box.left - left) / w;
  let x2 = (box.right - left) / w;
  let y1 = (box.top - top) / h;
  let y2 = (box.bottom - top) / h;

  x1 = Math.max(0, Math.min(1, x1));
  x2 = Math.max(0, Math.min(1, x2));
  y1 = Math.max(0, Math.min(1, y1));
  y2 = Math.max(0, Math.min(1, y2));

  return { x1, y1, x2, y2 };
}

// Drag handling
cropStage.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  cropState.dragging = true;
  cropState.startX = e.clientX;
  cropState.startY = e.clientY;
  cropState.startTx = cropState.tx;
  cropState.startTy = cropState.ty;
  cropStage.setPointerCapture(e.pointerId);
});

cropStage.addEventListener("pointermove", (e) => {
  if (!cropState.dragging) return;
  const dx = e.clientX - cropState.startX;
  const dy = e.clientY - cropState.startY;
  cropState.tx = cropState.startTx + dx;
  cropState.ty = cropState.startTy + dy;
  clampCropOffsets();
  updateCropVisual();
});

cropStage.addEventListener("pointerup", (e) => {
  cropState.dragging = false;
  try { cropStage.releasePointerCapture(e.pointerId); } catch (_) {}
});
cropStage.addEventListener("pointercancel", () => {
  cropState.dragging = false;
});

cropZoomInput.addEventListener("input", () => {
  const z = parseFloat(cropZoomInput.value) || 1;
  // Зум вокруг центра области кадрирования: сохраняем визуальный центр
  const oldZoom = cropState.zoom;
  const newZoom = z;

  // Текущая точка в центре crop-box в координатах изображения:
  const { scale: oldScale } = getDisplaySize();
  const box = getCropBoxRect();
  const centerStageX = (box.left + box.right) / 2;
  const centerStageY = (box.top + box.bottom) / 2;

  const oldBaseLeft = (STAGE_SIZE - cropState.naturalW * oldScale) / 2;
  const oldBaseTop = (STAGE_SIZE - cropState.naturalH * oldScale) / 2;
  const oldImgLeft = oldBaseLeft + cropState.tx;
  const oldImgTop = oldBaseTop + cropState.ty;

  const imgCenterX = (centerStageX - oldImgLeft) / oldScale;
  const imgCenterY = (centerStageY - oldImgTop) / oldScale;

  cropState.zoom = newZoom;
  const { w, h } = getDisplaySize();
  const newBaseLeft = (STAGE_SIZE - w) / 2;
  const newBaseTop = (STAGE_SIZE - h) / 2;

  // Хотим, чтобы точка изображения (imgCenterX, imgCenterY) осталась в центре box:
  const newScale = cropState.baseScale * newZoom;
  const desiredLeft = centerStageX - imgCenterX * newScale;
  const desiredTop = centerStageY - imgCenterY * newScale;

  cropState.tx = desiredLeft - newBaseLeft;
  cropState.ty = desiredTop - newBaseTop;

  clampCropOffsets();
  updateCropVisual();
});

cropResetBtn.addEventListener("click", () => {
  cropState.zoom = 1;
  cropState.tx = 0;
  cropState.ty = 0;
  cropZoomInput.value = "1";
  clampCropOffsets();
  updateCropVisual();
});

function closeCropModal() {
  cropModal.classList.add("hidden");
  if (cropSourceUrl) {
    URL.revokeObjectURL(cropSourceUrl);
    cropSourceUrl = null;
  }
}

cropCancelBtn.addEventListener("click", () => {
  closeCropModal();
  // Если ранее не было выбранного файла (только что выбрали и отменили), сбрасываем input
  if (!pendingCrop) {
    posterFileInput.value = "";
  }
});
cropCloseX.addEventListener("click", cropCancelBtn.click);
cropBackdrop.addEventListener("click", cropCancelBtn.click);

cropApplyBtn.addEventListener("click", () => {
  pendingCrop = computeNormalizedCrop();

  // Обновляем маленькое превью в форме
  const file = posterFileInput.files[0];
  if (file) {
    renderLocalCropPreview(file, pendingCrop);
  }
  posterPreviewStatus.textContent = "Область кадрирования выбрана";
  closeCropModal();
});

function renderLocalCropPreview(file, crop) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");

    const sx = crop.x1 * img.naturalWidth;
    const sy = crop.y1 * img.naturalHeight;
    const sw = (crop.x2 - crop.x1) * img.naturalWidth;
    const sh = (crop.y2 - crop.y1) * img.naturalHeight;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 96, 96);

    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = url;

    posterPreviewImg.src = canvas.toDataURL("image/jpeg", 0.85);
    posterPreviewBox.classList.remove("hidden");
  };
  img.onerror = () => URL.revokeObjectURL(url);
  img.src = url;
}

// ---------- POSTER SELECTION ----------
posterFileInput.addEventListener("change", () => {
  const file = posterFileInput.files[0];
  if (!file) {
    hidePosterPreview();
    return;
  }
  const allowed = ["image/jpeg", "image/png"];
  if (!allowed.includes(file.type)) {
    alert("Допустимы только .jpg и .png");
    posterFileInput.value = "";
    hidePosterPreview();
    return;
  }
  if (file.size > 3 * 1024 * 1024) {
    alert("Файл больше 3 МБ (ограничение API Gateway)");
    posterFileInput.value = "";
    hidePosterPreview();
    return;
  }
  pendingCrop = null;
  openCropModal(file);
});

posterEditCropBtn.addEventListener("click", () => {
  const file = posterFileInput.files[0];
  if (!file) return;
  // Сохраним текущий crop, чтобы если пользователь отменит — остался старый
  const prevCrop = pendingCrop;
  openCropModal(file);
  // Если закрыли без применения — восстановим
  const restoreOnCancel = () => {
    if (!pendingCrop && prevCrop) {
      pendingCrop = prevCrop;
    }
  };
  // Простое решение: при открытии редактирования не трогаем pendingCrop до Apply
});

posterClearBtn.addEventListener("click", () => {
  posterFileInput.value = "";
  posterFileKeyInput.value = "";
  pendingCrop = null;
  hidePosterPreview();
});

function hidePosterPreview() {
  posterPreviewBox.classList.add("hidden");
  posterPreviewImg.removeAttribute("src");
  posterPreviewStatus.textContent = "";
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
}

async function uploadPosterIfNeeded() {
  const file = posterFileInput.files[0];
  if (!file) return null;

  const fd = new FormData();
  fd.append("file", file);
  if (pendingCrop) {
    fd.append("crop_x1", String(pendingCrop.x1));
    fd.append("crop_y1", String(pendingCrop.y1));
    fd.append("crop_x2", String(pendingCrop.x2));
    fd.append("crop_y2", String(pendingCrop.y2));
  }

  const res = await apiFetch("/api/upload-poster", {
    method: "POST",
    body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Ошибка загрузки постера");
  }
  const data = await res.json();
  return data.key;
}

// ---------- ITEMS ----------
async function loadItems() {
  itemsList.innerHTML = `<p class="empty">Загрузка...</p>`;
  try {
    const res = await apiFetch(API_URL);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const items = await res.json();
    renderItems(items);
  } catch (e) {
    itemsList.innerHTML = `<p class="empty">Ошибка загрузки: ${escapeHtml(e.message)}</p>`;
  }
}

function renderItems(items) {
  if (!items.length) {
    itemsList.innerHTML = `<p class="empty">Записей пока нет. Добавьте первую!</p>`;
    return;
  }

  itemsList.innerHTML = items.map((item) => {
    const isProcessed = item.processing_status === "processed" && !!item.thumb_url;

    return `
      <article class="item-card" data-id="${item.id}">
        <div class="poster-single" title="Превью, сгенерированное Serverless-функцией">
          ${
            isProcessed
              ? `<img src="${item.thumb_url}" alt="${escapeHtml(item.title)}"
                      onerror="this.outerHTML='<span>Превью не загрузилось</span>'" />
                 <span class="poster-tag">Serverless 300×300</span>`
              : `<span>⏳ Serverless обрабатывает превью...</span>`
          }
        </div>

        <div>
          <span class="badge ${isProcessed ? "ok" : "pending"}">
            ${isProcessed ? "Serverless: processed" : "Serverless: pending"}
          </span>
        </div>

        <h3 class="item-title">${escapeHtml(item.title)}</h3>
        <div class="item-meta">
          ${escapeHtml(item.category)} • ★ ${item.rating} • ${new Date(item.created_at).toLocaleString()}
        </div>
        ${item.review ? `<p class="item-review">${escapeHtml(item.review)}</p>` : ""}

        <div class="item-actions">
          <button class="btn secondary small" onclick="checkThumb(${item.id})">Проверить превью</button>
          <button class="btn secondary small" onclick="editItem(${item.id})">Изменить</button>
          <button class="btn danger small" onclick="deleteItem(${item.id})">Удалить</button>
        </div>
      </article>
    `;
  }).join("");
}

function resetForm() {
  itemForm.reset();
  itemIdInput.value = "";
  posterFileKeyInput.value = "";
  pendingCrop = null;
  ratingInput.value = "8.5";
  formTitle.textContent = "Добавить запись";
  cancelBtn.classList.add("hidden");
  hidePosterPreview();
}

itemForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  submitBtn.disabled = true;
  submitBtn.textContent = "Сохранение...";

  try {
    const uploadedKey = await uploadPosterIfNeeded();
    const posterFile = uploadedKey || posterFileKeyInput.value || "";

    const payload = {
      title: titleInput.value,
      category: categoryInput.value,
      rating: parseFloat(ratingInput.value || "0"),
      poster_file: posterFile,
      review: reviewInput.value,
    };

    const id = itemIdInput.value;
    const url = id ? `${API_URL}/${id}` : API_URL;
    const method = id ? "PUT" : "POST";

    const res = await apiFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert("Ошибка: " + (err.error || res.status));
      return;
    }

    const saved = await res.json();
    resetForm();
    loadItems();

    if (uploadedKey && saved && saved.id) {
      setTimeout(async () => {
        try { await checkThumb(saved.id, true); } catch (e) {}
      }, 4000);
    }
  } catch (err) {
    alert("Ошибка: " + err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Сохранить";
  }
});

async function editItem(id) {
  const res = await apiFetch(`${API_URL}/${id}`);
  if (!res.ok) return;
  const item = await res.json();

  itemIdInput.value = item.id;
  titleInput.value = item.title;
  categoryInput.value = item.category;
  ratingInput.value = item.rating;
  reviewInput.value = item.review || "";

  posterFileKeyInput.value = item.poster_file || "";
  posterFileInput.value = "";
  pendingCrop = null;

  if (item.thumb_url) {
    posterPreviewImg.src = item.thumb_url;
    posterPreviewBox.classList.remove("hidden");
    posterPreviewStatus.textContent = "Текущее превью (можно выбрать новый файл)";
  } else {
    hidePosterPreview();
  }

  formTitle.textContent = `Редактировать запись #${item.id}`;
  cancelBtn.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function deleteItem(id) {
  if (!confirm(`Удалить запись #${id}?`)) return;
  const res = await apiFetch(`${API_URL}/${id}`, { method: "DELETE" });
  if (res.ok) loadItems();
}

async function checkThumb(id, silent = false) {
  try {
    const res = await apiFetch(`${API_URL}/${id}/check-thumb`, { method: "POST" });
    const data = await res.json();
    if (res.ok) {
      if (!silent) alert(data.message || "Проверено");
      loadItems();
    } else if (!silent) {
      alert("Ошибка проверки превью");
    }
  } catch (e) {
    if (!silent) alert("Ошибка: " + e.message);
  }
}

cancelBtn.addEventListener("click", resetForm);
refreshBtn.addEventListener("click", loadItems);

// ---------- INIT ----------
checkAuth();
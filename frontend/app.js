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
const posterClearBtn = document.getElementById("poster-clear-btn");
const cancelBtn = document.getElementById("cancel-btn");
const submitBtn = document.getElementById("submit-btn");
const itemsList = document.getElementById("items-list");
const refreshBtn = document.getElementById("refresh-btn");

let currentObjectUrl = null;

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
    // Автоматический вход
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

// ---------- POSTER PREVIEW ----------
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
    alert("Файл больше 3 МБ");
    posterFileInput.value = "";
    hidePosterPreview();
    return;
  }
  if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
  currentObjectUrl = URL.createObjectURL(file);
  posterPreviewImg.src = currentObjectUrl;
  posterPreviewBox.classList.remove("hidden");
});

posterClearBtn.addEventListener("click", () => {
  posterFileInput.value = "";
  posterFileKeyInput.value = "";
  hidePosterPreview();
});

function hidePosterPreview() {
  posterPreviewBox.classList.add("hidden");
  posterPreviewImg.removeAttribute("src");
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
    const origUrl = item.poster_url || (item.poster_file ? `${BUCKET_URL}/${item.poster_file}` : "");
    const hasPoster = !!origUrl;

    return `
      <article class="item-card" data-id="${item.id}">
        <div class="posters">
          <div class="poster-box" title="Оригинал из Object Storage">
            ${
              hasPoster
                ? `<img src="${origUrl}" alt="${escapeHtml(item.title)}"
                        onerror="this.outerHTML='<span>Нет изображения</span>'" />
                   <span class="poster-tag">оригинал</span>`
                : `<span>Нет постера</span>`
            }
          </div>
          <div class="poster-box" title="Превью от Serverless-функции">
            ${
              isProcessed
                ? `<img src="${item.thumb_url}" alt="превью ${escapeHtml(item.title)}"
                        onerror="this.outerHTML='<span>Превью не загрузилось</span>'" />
                   <span class="poster-tag">превью</span>`
                : `<span>${hasPoster ? "Превью готовится" : "Нет постера"}</span>`
            }
          </div>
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

    // Если загружали новый постер — через 4 сек. тихо проверим превью
    if (uploadedKey && saved && saved.id) {
      setTimeout(async () => {
        try {
          await checkThumb(saved.id, true);
        } catch (e) { /* ignore */ }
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

  // Сохраняем текущий ключ постера — если пользователь не выберет новый файл,
  // он останется прежним.
  posterFileKeyInput.value = item.poster_file || "";
  posterFileInput.value = "";

  // Показываем текущий постер в превью-боксе
  if (item.poster_file) {
    const origUrl = item.poster_url || `${BUCKET_URL}/${item.poster_file}`;
    posterPreviewImg.src = origUrl;
    posterPreviewBox.classList.remove("hidden");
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
const BUCKET_URL = document.body.dataset.bucketUrl || "__BUCKET_URL__";
const API_URL = "/api/items";

const form = document.getElementById("item-form");
const formTitle = document.getElementById("form-title");
const itemIdInput = document.getElementById("item-id");
const titleInput = document.getElementById("title");
const categoryInput = document.getElementById("category");
const ratingInput = document.getElementById("rating");
const posterFileInput = document.getElementById("poster_file");
const reviewInput = document.getElementById("review");
const cancelBtn = document.getElementById("cancel-btn");
const itemsList = document.getElementById("items-list");
const refreshBtn = document.getElementById("refresh-btn");

function resetForm() {
  form.reset();
  itemIdInput.value = "";
  ratingInput.value = "8.5";
  formTitle.textContent = "Добавить запись";
  cancelBtn.classList.add("hidden");
}

async function loadItems() {
  itemsList.innerHTML = `<p class="empty">Загрузка...</p>`;
  try {
    const res = await fetch(API_URL);
    const items = await res.json();
    renderItems(items);
  } catch (e) {
    itemsList.innerHTML = `<p class="empty">Ошибка загрузки: ${e.message}</p>`;
  }
}

function renderItems(items) {
  if (!items.length) {
    itemsList.innerHTML = `<p class="empty">Записей пока нет. Добавьте первую!</p>`;
    return;
  }

  itemsList.innerHTML = items
    .map((item) => {
      const isProcessed = item.processing_status === "processed" && item.thumb_url;
      const origPoster = `${BUCKET_URL}/${item.poster_file}`;
      return `
        <article class="item-card" data-id="${item.id}">
          <div class="posters">
            <div class="poster-box" title="Оригинал из Object Storage">
              <img src="${origPoster}" alt="${item.title}" />
            </div>
            <div class="poster-box" title="Превью от Serverless-функции">
              ${
                isProcessed
                  ? `<img src="${item.thumb_url}" alt="thumb" />`
                  : `<span>Нет превью</span>`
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
            <button class="btn secondary small" onclick="checkThumb(${item.id})">
              Проверить превью
            </button>
            <button class="btn secondary small" onclick="editItem(${item.id})">
              Изменить
            </button>
            <button class="btn danger small" onclick="deleteItem(${item.id})">
              Удалить
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

function escapeHtml(str) {
  return String(str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    title: titleInput.value,
    category: categoryInput.value,
    rating: parseFloat(ratingInput.value || "0"),
    poster_file: posterFileInput.value,
    review: reviewInput.value,
  };

  const id = itemIdInput.value;
  const url = id ? `${API_URL}/${id}` : API_URL;
  const method = id ? "PUT" : "POST";

  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert("Ошибка: " + (err.error || res.status));
    return;
  }

  resetForm();
  loadItems();
});

async function editItem(id) {
  const res = await fetch(`${API_URL}/${id}`);
  if (!res.ok) return;
  const item = await res.json();
  itemIdInput.value = item.id;
  titleInput.value = item.title;
  categoryInput.value = item.category;
  ratingInput.value = item.rating;
  posterFileInput.value = item.poster_file || "poster1.jpg";
  reviewInput.value = item.review || "";
  formTitle.textContent = `Редактировать запись #${item.id}`;
  cancelBtn.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function deleteItem(id) {
  if (!confirm(`Удалить запись #${id}?`)) return;
  const res = await fetch(`${API_URL}/${id}`, { method: "DELETE" });
  if (res.ok) loadItems();
}

async function checkThumb(id) {
  const res = await fetch(`${API_URL}/${id}/check-thumb`, { method: "POST" });
  const data = await res.json();
  if (res.ok) {
    alert(data.message || "Проверено");
    loadItems();
  } else {
    alert("Ошибка проверки превью");
  }
}

cancelBtn.addEventListener("click", resetForm);
refreshBtn.addEventListener("click", loadItems);

loadItems();
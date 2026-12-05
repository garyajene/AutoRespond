import {mediaRequest, uploadImage} from "./media-client.js";

const library = document.querySelector("#media-library");
const grid = document.querySelector("#media-grid");
const search = document.querySelector("#media-search");
const status = document.querySelector("#media-status");
const preview = document.querySelector("#media-preview");
const drop = document.querySelector("#media-drop");
const input = document.querySelector("#media-upload");
let images = [];
let busy = false;

function message(text) {
    status.textContent = text;
}

function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
}

function formData(name) {
    const data = new FormData();
    data.set("csrf", library.dataset.csrf);
    if (name !== undefined) data.set("filename", name);
    return data;
}

function showPreview(image) {
    preview.querySelector("h2").textContent = image.filename;
    const img = preview.querySelector("img");
    img.src = image.url;
    img.alt = image.filename;
    preview.showModal();
}

function render() {
    grid.replaceChildren();
    const visible = images.filter(image => image.filename.toLowerCase().includes(search.value.trim().toLowerCase()));
    if (!visible.length) grid.append(element("p", search.value ? "No matching images." : "No images uploaded yet."));
    for (const image of visible) {
        const card = element("article");
        card.className = "template-card media-card";
        const view = element("button");
        view.type = "button";
        view.className = "media-thumbnail";
        view.setAttribute("aria-label", `Preview ${image.filename}`);
        const img = element("img");
        img.loading = "lazy";
        img.alt = "";
        img.src = image.url;
        view.append(img);
        view.addEventListener("click", () => showPreview(image));
        const info = element("div");
        info.className = "template-card-info";
        info.append(element("h2", image.filename));
        info.append(element("p", `${Math.max(1, Math.round(image.file_size / 1024))} KB`));
        const actions = element("div");
        actions.className = "fields";
        const rename = element("button", "Rename");
        rename.className = "quiet";
        const remove = element("button", "Delete");
        remove.className = "quiet";
        rename.addEventListener("click", async () => {
            const name = window.prompt("Image name", image.filename);
            if (name === null) return;
            rename.disabled = true;
            try {
                const result = await mediaRequest(`${library.dataset.api}/${image.id}/rename`, formData(name));
                Object.assign(image, result.image);
                render();
                message(`Renamed to ${image.filename}.`);
            } catch (error) {
                message(error.message);
            } finally {
                rename.disabled = false;
            }
        });
        remove.addEventListener("click", async () => {
            if (!window.confirm(`Delete ${image.filename}?`)) return;
            remove.disabled = true;
            try {
                await mediaRequest(`${library.dataset.api}/${image.id}/delete`, formData());
                images = images.filter(item => item.id !== image.id);
                render();
                message(`Deleted ${image.filename}.`);
            } catch (error) {
                message(error.message);
            } finally {
                remove.disabled = false;
            }
        });
        actions.append(rename, remove);
        info.append(actions);
        card.append(view, info);
        grid.append(card);
    }
}

async function upload(files) {
    if (busy || !files.length) return;
    busy = true;
    input.disabled = true;
    const failures = [];
    let completed = 0;
    for (const file of files) {
        message(`Uploading ${file.name}…`);
        try {
            images.unshift(await uploadImage(library.dataset.api, library.dataset.csrf, file));
            completed += 1;
        } catch (error) {
            failures.push(`${file.name}: ${error.message}`);
        }
    }
    message([completed ? `Uploaded ${completed} image${completed === 1 ? "" : "s"}.` : "", ...failures].filter(Boolean).join(" "));
    busy = false;
    input.disabled = false;
    input.value = "";
    render();
}

input.addEventListener("change", () => upload([...input.files]));
search.addEventListener("input", render);
drop.addEventListener("dragover", event => {
    event.preventDefault();
    drop.classList.add("drag-over");
});
drop.addEventListener("dragleave", () => drop.classList.remove("drag-over"));
drop.addEventListener("drop", event => {
    event.preventDefault();
    drop.classList.remove("drag-over");
    upload([...event.dataTransfer.files]);
});
message("Loading images…");
mediaRequest(library.dataset.api).then(data => {
    const uploaded = new Set(images.map(image => image.id));
    images.push(...data.images.filter(image => !uploaded.has(image.id)));
    if (!busy) message("");
    render();
}).catch(error => message(error.message));

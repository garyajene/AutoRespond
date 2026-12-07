import {mediaRequest, uploadImage} from "./media-client.js";

const find = (id) => document.getElementById(id);
const builder = find("email-builder");
const form = find("template-editor");
const htmlField = find("template-html");
const save = find("builder-save");
const status = find("builder-status");
const canvas = find("builder-canvas");
const blockForm = find("email-block-form");
const alignment = find("email-alignment");
const alignmentButtons = alignment.querySelectorAll("[data-align]");
const textContainers = "h1,h2,h3,h4,h5,h6,p,li,div,td,th,blockquote,pre";
const fields = find("email-block-fields");
const sourceDialog = find("builder-source-dialog");
const sourceField = find("builder-source-html");
const preview = find("builder-preview");
const previewRequest = find("preview-request");
const mediaDialog = find("builder-media-dialog");
const mediaItems = find("builder-media-items");
const api = builder.dataset.mediaApi;
const csrf = form.elements.csrf.value;
const unsubscribe = "{{unsubscribe_url}}";
const dragType = "application/x-autorespond-block";
const marker = "data-autorespond-canvas-node";
const candidates = "h1,h2,h3,h4,h5,h6,p,li,a,img,hr,div,span,td,th,blockquote,pre";
const emptyEmail = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:24px;font:16px/1.5 Arial,sans-serif;color:#172436"></body></html>';

let html = htmlField.value || emptyEmail;
let email = parse(html);
let selected;
let visibleBlocks = [];
let frameVersion = 0;
let canvasScroll = 0;
let blockEdited = false;
let uploading = false;
let saving = false;
const undo = [];
const redo = [];

function parse(value) {
    return new DOMParser().parseFromString(value, "text/html");
}

function message(value) {
    status.textContent = value;
}

function textNodes(block) {
    const nodes = [];
    const walker = email.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.data.trim() || node.parentElement.closest("script,style")) continue;
        const link = node.parentElement.closest("a");
        if (link && link !== blockLink(block)) continue;
        nodes.push(node);
    }
    return nodes;
}

function blockLink(block) {
    return block.dataset.emailBlock === "button" ? block.querySelector("a") : block.closest("a");
}

function isBlock(block) {
    if (block.matches("img,hr,a,[data-email-block]")) return true;
    return [...block.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.data.trim());
}

function renderCanvas() {
    if (canvas.contentDocument?.documentElement.dataset.canvasVersion === String(frameVersion)) {
        canvasScroll = canvas.contentWindow.scrollY;
    }
    const copy = email.cloneNode(true);
    const originals = [...email.body.querySelectorAll(candidates)];
    visibleBlocks = [];
    const version = ++frameVersion;
    copy.body.querySelectorAll("[" + marker + "]").forEach(node => node.removeAttribute(marker));
    [...copy.body.querySelectorAll(candidates)].forEach((node, index) => {
        if (!isBlock(originals[index]) || originals[index].parentElement.closest('[data-email-block="button"]')) return;
        node.setAttribute(marker, String(visibleBlocks.push(originals[index]) - 1));
    });
    const clean = DOMPurify.sanitize(copy.documentElement.outerHTML, {
        WHOLE_DOCUMENT: true,
        RETURN_DOM: true,
        USE_PROFILES: {html: true},
        FORBID_TAGS: ["base", "iframe", "object", "embed", "form", "link", "meta", "script"],
    });
    const style = document.createElement("style");
    style.textContent = `
        html { min-height: 100% !important; }
        body { min-height: 55vh !important; }
        [${marker}] { cursor: grab !important; }
        img[${marker}]:not([src]) { width: 120px; }
        [${marker}]:hover { outline: 1px dashed #176985 !important; outline-offset: 2px; }
        [data-canvas-selected] { outline: 2px solid #176985 !important; outline-offset: 2px; }
        [data-drop-edge="before"] { box-shadow: 0 -4px #1883aa !important; }
        [data-drop-edge="after"] { box-shadow: 0 4px #1883aa !important; }
        .canvas-empty { margin: 2rem auto; padding: 2rem; max-width: 20rem; text-align: center;
            color: #53627a; border: 2px dashed #bac9d8; border-radius: .5rem; font: 16px Arial, sans-serif; }
    `;
    clean.querySelector("head").append(style);
    clean.setAttribute("data-canvas-version", String(version));
    const instruction = document.createElement("p");
    instruction.className = "canvas-empty";
    instruction.textContent = "Drag a block here or click one to add it.";
    if (!email.body.textContent.trim() && !email.body.querySelector("img,hr")) {
        clean.querySelector("body").append(instruction);
    }
    canvas.srcdoc = "<!doctype html>" + clean.outerHTML;
    renderInspector();
}

function select(block) {
    selected = block;
    const doc = canvas.contentDocument;
    doc?.querySelectorAll("[data-canvas-selected]").forEach(node => node.removeAttribute("data-canvas-selected"));
    doc?.querySelector(`[${marker}="${visibleBlocks.indexOf(block)}"]`)?.setAttribute("data-canvas-selected", "");
    renderInspector();
}

function field(label, name, value, multiline = false) {
    const wrapper = document.createElement("label");
    const input = document.createElement(multiline ? "textarea" : "input");
    input.name = name;
    input.value = value;
    wrapper.append(label, input);
    fields.append(wrapper);
}

function movable(block) {
    // A cell is editable, but moving it as a content block would break its table.
    return block && !block.matches("td,th,li");
}

function alignmentTarget(block) {
    if (block.matches("img,hr")) return block;
    return block.closest(textContainers);
}

function showAlignment() {
    const target = alignmentTarget(selected);
    let value;
    if (target?.matches("img,hr")) {
        const {marginLeft, marginRight} = target.style;
        if (marginLeft === "auto") value = marginRight === "auto" ? "center" : "right";
        else if (marginRight === "auto") value = "left";
    } else {
        const doc = canvas.contentDocument;
        const item = doc?.querySelector(`[${marker}="${visibleBlocks.indexOf(selected)}"]`);
        const container = item && alignmentTarget(item);
        value = container && canvas.contentWindow.getComputedStyle(container).textAlign;
        if (value === "start") value = "left";
        if (value === "end") value = "right";
    }
    alignmentButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.align === value)));
}

function alignBlock(value) {
    let target = alignmentTarget(selected);
    if (!target) {
        const inline = blockLink(selected) || selected;
        target = email.createElement("div");
        inline.before(target);
        target.append(inline);
    }
    if (target.matches("img,hr")) {
        target.removeAttribute("align");
        target.style.cssFloat = "none";
        target.style.display = "block";
        target.style.marginLeft = value === "left" ? "0" : "auto";
        target.style.marginRight = value === "right" ? "0" : "auto";
    } else {
        target.style.textAlign = value;
        if (target.hasAttribute("align")) target.setAttribute("align", value);
    }
    commit();
}

function renderInspector() {
    blockEdited = false;
    fields.replaceChildren();
    blockForm.hidden = !selected;
    find("email-selection-hint").hidden = Boolean(selected);
    if (!selected) return;
    showAlignment();
    const image = selected.matches("img");
    const link = blockLink(selected);
    const nodes = textNodes(selected);
    nodes.forEach((node, index) => field(nodes.length === 1 ? "Text" : `Text ${index + 1}`, `text-${index}`, node.data, true));
    if (link && link.getAttribute("href") !== unsubscribe) field("Link URL", "href", link.getAttribute("href") || "");
    if (image) {
        field("Image URL", "src", selected.getAttribute("src") || "");
        field("Image description", "alt", selected.getAttribute("alt") || "");
    }
    find("email-image-tools").hidden = !image;
    find("email-block-apply").hidden = !fields.childElementCount;
    find("email-move-up").disabled = !movable(selected) || !selected.previousElementSibling;
    find("email-move-down").disabled = !movable(selected) || !selected.nextElementSibling;
    find("email-remove-block").disabled = selected.matches("td,th");
}

function record(nextHtml) {
    if (nextHtml !== html) {
        undo.push(html);
        if (undo.length > 50) undo.shift();
        redo.length = 0;
        html = nextHtml;
    }
    updateHistory();
    renderCanvas();
}

function updateHistory() {
    find("builder-undo").disabled = !undo.length;
    find("builder-redo").disabled = !redo.length;
}

function restore(value) {
    html = value;
    email = parse(html);
    selected = undefined;
    updateHistory();
    renderCanvas();
}

function commit() {
    record([...email.childNodes].map(node => {
        if (node.nodeType === Node.DOCUMENT_TYPE_NODE) return new XMLSerializer().serializeToString(node);
        if (node.nodeType === Node.COMMENT_NODE) return "<!--" + node.data + "-->";
        return node.outerHTML;
    }).join("\n"));
}

function createBlock(type) {
    const block = email.createElement({text: "p", image: "img", button: "p", divider: "hr"}[type]);
    block.dataset.emailBlock = type;
    if (type === "text") block.textContent = "Add your text here.";
    if (type === "image") {
        block.alt = "Add an image";
        block.style.cssText = "display:block;max-width:100%;height:auto;margin:16px 0;min-height:32px";
    }
    if (type === "button") {
        const link = email.createElement("a");
        link.href = "#";
        link.textContent = "Button text";
        link.style.cssText = "display:inline-block;padding:12px 20px;background:#17617b;color:#fff;text-decoration:none;border-radius:6px";
        block.append(link);
    }
    return block;
}

function insertionTarget(block) {
    if (!block) return email.body;
    const cell = block.closest("td,th");
    if (cell === block) return cell;
    const listItem = block.closest("li");
    if (listItem) return listItem.closest("ul,ol");
    // Insert at a flow-content boundary even when the pointer is over inline text.
    while (block.parentElement.matches("a,b,strong,i,em,p,span,h1,h2,h3,h4,h5,h6,pre")) block = block.parentElement;
    return block;
}

function place(block, target, before) {
    const insertion = insertionTarget(target);
    if (block.contains(insertion)) return;
    if (insertion.matches("body,td,th")) insertion.append(block);
    else if (before) insertion.before(block);
    else insertion.after(block);
    selected = block;
    commit();
}

function drag(event, value) {
    event.dataTransfer.clearData();
    event.dataTransfer.setData(dragType, value);
    event.dataTransfer.effectAllowed = "copy";
}

canvas.addEventListener("load", () => {
    const doc = canvas.contentDocument;
    if (doc?.documentElement.dataset.canvasVersion !== String(frameVersion)) return;
    const itemAt = (event) => event.target.closest?.("[" + marker + "]");
    const blockAt = (element) => visibleBlocks[Number(element?.getAttribute(marker))];
    const edge = (event, item) => {
        const bounds = item.getBoundingClientRect();
        return event.clientY < bounds.top + bounds.height / 2 ? "before" : "after";
    };
    let dropMarker;
    function clearDrop() {
        dropMarker?.removeAttribute("data-drop-edge");
        dropMarker = undefined;
    }
    canvas.contentWindow.scrollTo(0, canvasScroll);
    select(selected);
    doc.querySelectorAll("[" + marker + "]").forEach(item => {
        item.tabIndex = 0;
    });
    let pointerDrag;
    let suppressClick = false;
    doc.addEventListener("click", (event) => {
        event.preventDefault();
        if (suppressClick) return;
        const block = blockAt(itemAt(event));
        if (block) select(block);
    });
    doc.addEventListener("auxclick", (event) => event.preventDefault());
    doc.addEventListener("keydown", (event) => {
        const block = blockAt(itemAt(event));
        if (block && ["Enter", " "].includes(event.key)) {
            event.preventDefault();
            select(block);
            (fields.querySelector("input,textarea") || find("email-remove-block")).focus();
        }
    });
    doc.addEventListener("dragstart", event => event.preventDefault());
    doc.addEventListener("pointerdown", (event) => {
        suppressClick = false;
        const item = itemAt(event);
        if (event.button !== 0 || event.pointerType === "touch" || !movable(blockAt(item))) return;
        event.preventDefault();
        pointerDrag = {item, x: event.clientX, y: event.clientY, moved: false};
        item.setPointerCapture(event.pointerId);
    });
    doc.addEventListener("pointermove", (event) => {
        if (!pointerDrag) return;
        const distance = Math.hypot(event.clientX - pointerDrag.x, event.clientY - pointerDrag.y);
        if (!pointerDrag.moved && distance < 5) return;
        pointerDrag.moved = true;
        clearDrop();
        dropMarker = doc.elementFromPoint(event.clientX, event.clientY)?.closest("[" + marker + "]");
        if (dropMarker && dropMarker !== pointerDrag.item) {
            dropMarker.setAttribute("data-drop-edge", edge(event, dropMarker));
        }
    });
    doc.addEventListener("pointerup", (event) => {
        if (!pointerDrag) return;
        const {item, moved} = pointerDrag;
        const target = dropMarker;
        pointerDrag = undefined;
        clearDrop();
        if (!moved) return;
        suppressClick = true;
        if (target && item !== target) place(blockAt(item), blockAt(target), edge(event, target) === "before");
    });
    doc.addEventListener("pointercancel", () => {
        pointerDrag = undefined;
        clearDrop();
    });
    doc.addEventListener("dragover", (event) => {
        if (!event.dataTransfer.types.includes(dragType)) return;
        event.preventDefault();
        clearDrop();
        dropMarker = itemAt(event);
        if (dropMarker) dropMarker.setAttribute("data-drop-edge", edge(event, dropMarker));
    });
    doc.addEventListener("dragleave", (event) => {
        if (!event.relatedTarget) clearDrop();
    });
    doc.addEventListener("dragend", clearDrop);
    doc.addEventListener("drop", (event) => {
        event.preventDefault();
        const value = event.dataTransfer.getData(dragType);
        const target = itemAt(event);
        const before = target && edge(event, target) === "before";
        clearDrop();
        const [action, id] = value.split(":");
        const destination = blockAt(target);
        if (action === "add" && ["text", "image", "button", "divider"].includes(id)) {
            setTimeout(() => place(createBlock(id), destination, before), 0);
        }
    });
});

builder.querySelectorAll("[data-email-add]").forEach(button => {
    button.addEventListener("click", () => place(createBlock(button.dataset.emailAdd), selected, false));
    button.addEventListener("dragstart", event => drag(event, "add:" + button.dataset.emailAdd));
});

function validLink(value) {
    return !value || /^(https?:\/\/|mailto:|tel:|#|\/(?!\/))/i.test(value);
}

function applyBlock() {
    const data = new FormData(blockForm);
    const href = data.get("href")?.trim();
    const src = data.get("src")?.trim();
    if (href !== undefined && !validLink(href)) {
        throw new Error("Enter a valid link URL.");
    }
    if (src !== undefined && src !== (selected.getAttribute("src") || "") &&
        !/^(https?:\/\/|\/(?!\/))/i.test(src)) {
        throw new Error("Enter an image URL or choose an image from the Media Library.");
    }
    textNodes(selected).forEach((node, index) => { node.data = data.get(`text-${index}`); });
    if (href !== undefined) blockLink(selected).setAttribute("href", href);
    if (src !== undefined) {
        if (src) selected.setAttribute("src", src);
        selected.alt = data.get("alt");
    }
    commit();
    message("Block updated.");
}

alignmentButtons.forEach(button => button.addEventListener("click", () => {
    try {
        if (blockEdited) applyBlock();
        alignBlock(button.dataset.align);
        message("Alignment updated.");
    } catch (error) {
        message(error.message);
    }
}));

blockForm.addEventListener("input", () => { blockEdited = true; });
blockForm.addEventListener("submit", (event) => {
    event.preventDefault();
    try {
        applyBlock();
    } catch (error) {
        message(error.message);
    }
});
find("email-move-up").addEventListener("click", () => {
    selected.previousElementSibling.before(selected);
    commit();
});
find("email-move-down").addEventListener("click", () => {
    selected.nextElementSibling.after(selected);
    commit();
});
find("email-remove-block").addEventListener("click", () => {
    selected.remove();
    selected = undefined;
    commit();
});
find("builder-undo").addEventListener("click", () => {
    redo.push(html);
    restore(undo.pop());
});
find("builder-redo").addEventListener("click", () => {
    undo.push(html);
    restore(redo.pop());
});

function setImage(block, image) {
    if (!email.body.contains(block)) return;
    block.src = image.url;
    if (!block.alt || block.alt === "Add an image") block.alt = image.filename;
    commit();
    message("Image added.");
}

find("builder-upload").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    const block = selected;
    if (!file || uploading || saving) return;
    uploading = true;
    save.disabled = true;
    message("Uploading image…");
    try {
        setImage(block, await uploadImage(api, csrf, file));
    } catch (error) {
        message(error.message);
    } finally {
        uploading = false;
        save.disabled = false;
        event.target.value = "";
    }
});
find("builder-assets").addEventListener("click", async () => {
    const block = selected;
    mediaItems.textContent = "Loading images…";
    mediaDialog.showModal();
    try {
        const {images} = await mediaRequest(api);
        mediaItems.replaceChildren();
        if (!images.length) mediaItems.textContent = "No images yet. Use Upload image to add one.";
        images.forEach(image => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "quiet";
            const thumbnail = document.createElement("img");
            thumbnail.src = image.url;
            thumbnail.alt = "";
            button.append(thumbnail, image.filename);
            button.addEventListener("click", () => {
                setImage(block, image);
                mediaDialog.close();
            });
            mediaItems.append(button);
        });
    } catch (error) {
        mediaItems.textContent = error.message;
    }
});

function output() {
    if (html.length > 500000) throw new Error("The email is too large. Use the Media Library for images.");
    if (!email.body.textContent.trim() && !email.body.querySelector("img,hr")) {
        throw new Error("Add content before saving or previewing the email.");
    }
    return html;
}

find("builder-source").addEventListener("click", () => {
    try {
        if (blockEdited) applyBlock();
        sourceField.value = html;
        find("builder-source-error").hidden = true;
        sourceDialog.showModal();
    } catch (error) {
        message(error.message);
    }
});
find("builder-source-cancel").addEventListener("click", () => sourceDialog.close());
find("builder-source-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const next = sourceField.value;
    if (!next.trim() || next.length > 500000) {
        const error = find("builder-source-error");
        error.textContent = "Enter email HTML of up to 500,000 characters.";
        error.hidden = false;
        return;
    }
    if (next !== html) {
        email = parse(next);
        selected = undefined;
        record(next);
        message("HTML applied. Save the template to keep your changes.");
    }
    sourceDialog.close();
});

function openPreview(mobile) {
    try {
        if (blockEdited) applyBlock();
        previewRequest.elements.html.value = output();
        preview.classList.toggle("mobile", mobile);
        preview.showModal();
        previewRequest.requestSubmit();
    } catch (error) {
        message(error.message);
    }
}
find("desktop-preview").addEventListener("click", () => openPreview(false));
find("mobile-preview").addEventListener("click", () => openPreview(true));

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || uploading) return;
    try {
        if (blockEdited) applyBlock();
        htmlField.value = output();
        message("Saving email…");
        save.disabled = true;
        saving = true;
        const response = await fetch(form.action, {method: "POST", body: new FormData(form)});
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.redirect) throw new Error(data.error || "The email could not be saved. Your edits are still open.");
        window.location.assign(data.redirect);
    } catch (error) {
        message(error.message);
        save.disabled = false;
        saving = false;
    }
});
window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
        saving = false;
        save.disabled = uploading;
    }
});

renderCanvas();
save.disabled = false;
find("builder-source").disabled = false;
message("Drag or click a block to add it. Select a block in the email to edit it.");

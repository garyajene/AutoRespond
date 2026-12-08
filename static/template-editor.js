import {mediaRequest, uploadImage} from "./media-client.js";

const find = (id) => document.getElementById(id);
const builder = find("email-builder");
const form = find("template-editor");
const htmlField = find("template-html");
const saveButtons = form.querySelectorAll('button[type="submit"]');
const status = find("builder-status");
const canvas = find("builder-canvas");
const blockForm = find("email-block-form");
const alignment = find("email-alignment");
const alignmentButtons = alignment.querySelectorAll("[data-align]");
const textContainers = "h1,h2,h3,h4,h5,h6,p,li,div,td,th,blockquote,pre";
const fields = find("email-block-fields");
const formatFields = find("email-format-fields");
const linkButton = find("email-text-link-button");
const textCommands = [...builder.querySelectorAll("[data-text-command]")];
const textGrip = find("email-drag-text");
const linkDialog = find("email-link-dialog");
const linkUrl = find("email-link-url");
const inlineTags = "a,abbr,b,bdi,bdo,br,cite,code,del,em,font,i,ins,kbd,mark,q,s,samp,small,span,strike,strong,sub,sup,time,u,var,wbr";
const inlineOptions = {
    ALLOWED_TAGS: inlineTags.split(","),
    ADD_ATTR: ["target"],
    FORBID_ATTR: ["contenteditable", "tabindex"],
    RETURN_DOM_FRAGMENT: true,
};
const blockTags = new Map([["text", "p"], ["image", "img"], ["button", "p"], ["link", "p"], ["video", "p"], ["divider", "hr"]]);
const linkedBlocks = '[data-email-block="button"],[data-email-block="link"],[data-email-block="video"]';
const textFormats = [
    ["Font weight", "fontWeight", [["normal", "Regular"], ["bold", "Bold"]]],
    ["Font style", "fontStyle", [["normal", "Regular"], ["italic", "Italic"]]],
    ["Underline", "textDecoration", [["none", "Off"], ["underline", "On"]]],
    ["Letter case", "textTransform", [["none", "As typed"], ["uppercase", "UPPERCASE"], ["lowercase", "lowercase"], ["capitalize", "Capitalize Words"]]],
];
const sourceDialog = find("builder-source-dialog");
const sourceField = find("builder-source-html");
const preview = find("builder-preview");
const previewRequest = find("preview-request");
const previewFrame = preview.querySelector("iframe");
const savedPreview = find("saved-preview");
const savedHtml = htmlField.value;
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
let liveStart;
let liveTimer;
let inspectorTextNodes = [];
let linkSelection;
let focusAfterRender;
let uploading = false;
let saving = false;
const undo = [];
const redo = [];

function parse(value) {
    const model = new DOMParser().parseFromString(value, "text/html");
    // Imported fragments can have words and links directly under <body>.
    // Give each run a canvas block. The original source stays in html until edited.
    const run = [];
    function wrapRun() {
        if (run.some(node => node.nodeType === Node.TEXT_NODE && node.data.trim())) {
            const block = model.createElement("div");
            block.dataset.emailBlock = "text";
            const inlineNeighbor = [run[0].previousSibling, run.at(-1).nextSibling]
                .some(node => node?.nodeType === Node.ELEMENT_NODE && node.matches(inlineTags + ",img"));
            if (inlineNeighbor) block.style.display = "inline";
            run[0].before(block);
            for (const node of run) block.append(node);
        }
        run.length = 0;
    }
    for (const node of [...model.body.childNodes]) {
        const inline = node.nodeType === Node.ELEMENT_NODE && node.matches(inlineTags) &&
            !node.matches(`[data-email-block],a[href="${unsubscribe}"]`) &&
            !(node.matches("a") && node.style.background) &&
            !node.querySelector(`:not(${inlineTags}),[data-email-block],a[href="${unsubscribe}"]`) &&
            !node.innerHTML.includes("<!--");
        if (node.nodeType === Node.TEXT_NODE || inline) run.push(node);
        else wrapRun();
    }
    wrapRun();
    return model;
}

function message(value) {
    status.textContent = value;
}

function updateSaveButtons() {
    for (const button of saveButtons) button.disabled = uploading || saving;
}

function textNodes(block) {
    const nodes = [];
    const ownerLink = blockLink(block);
    const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.data.trim() || node.parentElement.closest("script,style,[data-video-icon]")) continue;
        const link = node.parentElement.closest("a");
        if (link && link !== ownerLink) continue;
        nodes.push(node);
    }
    return nodes;
}

function blockLink(block) {
    return block.matches(linkedBlocks) ? block.querySelector("a") : block.closest("a");
}

function isRichBlock(block) {
    if (!block.matches(textContainers) || block.matches(linkedBlocks) || block.closest("a")) return false;
    if (!block.textContent.trim() && block.dataset.emailBlock !== "text") return false;
    if (block.querySelector(`a[href="${unsubscribe}"]`) || block.innerHTML.includes("<!--")) return false;
    if (block.children.length === 1 && block.firstElementChild.matches("a") &&
        block.firstElementChild.style.background && block.textContent.trim() === block.firstElementChild.textContent.trim()) return false;
    return !block.querySelector(`:not(${inlineTags})`);
}

function isBlock(block) {
    if (block.matches("img,hr,a,[data-email-block]") || isRichBlock(block)) return true;
    return [...block.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.data.trim());
}

function renderCanvas(refreshInspector = true) {
    if (canvas.contentDocument?.documentElement.dataset.canvasVersion === String(frameVersion)) {
        canvasScroll = canvas.contentWindow.scrollY;
    }
    const copy = email.cloneNode(true);
    const originals = [...email.body.querySelectorAll(candidates)];
    visibleBlocks = [];
    const version = ++frameVersion;
    copy.body.querySelectorAll("[" + marker + "]").forEach(node => node.removeAttribute(marker));
    const richParents = new Set();
    [...copy.body.querySelectorAll(candidates)].forEach((node, index) => {
        const block = originals[index];
        if (!isBlock(block) || block.parentElement.closest(linkedBlocks)) return;
        for (let parent = block.parentElement; parent; parent = parent.parentElement) {
            if (richParents.has(parent)) return;
        }
        if (isRichBlock(block)) richParents.add(block);
        node.setAttribute(marker, String(visibleBlocks.push(block) - 1));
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
        [${marker}][contenteditable="true"], [${marker}][contenteditable="true"] * { cursor: text !important; user-select: text !important; }
        [${marker}][contenteditable="true"] { min-height: 1em; }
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
    if (refreshInspector) renderInspector();
}

function select(block, refreshInspector = true) {
    if (block !== selected) flushLiveHistory();
    selected = block;
    const doc = canvas.contentDocument;
    const rendered = renderedSelection();
    doc?.querySelectorAll("[data-canvas-selected]").forEach(node => {
        if (node === rendered) return;
        node.removeAttribute("data-canvas-selected");
        node.removeAttribute("contenteditable");
    });
    if (rendered) {
        rendered.setAttribute("data-canvas-selected", "");
        if (isRichBlock(block)) rendered.contentEditable = "true";
    }
    updateTextToolbar();
    if (refreshInspector) renderInspector();
}

function labeledControl(container, label, control) {
    const wrapper = document.createElement("label");
    const caption = document.createElement("span");
    caption.id = "email-field-label-" + control.name;
    caption.textContent = label;
    control.setAttribute("aria-labelledby", caption.id);
    wrapper.append(caption, control);
    container.append(wrapper);
}

function field(label, name, value, multiline = false) {
    const input = document.createElement(multiline ? "textarea" : "input");
    input.name = name;
    input.value = value;
    input.defaultValue = value;
    labeledControl(fields, label, input);
}

function colorField(label, property, value) {
    const input = document.createElement("input");
    input.type = "color";
    input.name = property;
    input.value = colorHex(value);
    input.defaultValue = input.value;
    labeledControl(formatFields, label, input);
}

function colorHex(value) {
    if (/^#[0-9a-f]{6}$/i.test(value)) return value;
    if (/^#[0-9a-f]{3}$/i.test(value)) return "#" + [...value.slice(1)].map(digit => digit.repeat(2)).join("");
    const rgb = value.match(/^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
    return rgb ? "#" + rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, "0")).join("") : "#000000";
}

function formatTarget(block) {
    return blockLink(block) || block;
}

function renderFormats() {
    const target = formatTarget(selected);
    const rendered = canvas.contentDocument?.querySelector(`[${marker}="${visibleBlocks.indexOf(selected)}"]`);
    const renderedTarget = rendered && formatTarget(rendered);
    const style = renderedTarget && canvas.contentWindow.getComputedStyle(renderedTarget);
    const formats = isRichBlock(selected) ? textFormats.filter(([label]) => label === "Letter case") : textFormats;
    formats.forEach(([label, property, options]) => {
        const input = document.createElement("select");
        input.name = property;
        input.append(new Option("Current", ""), ...options.map(([value, name]) => new Option(name, value)));
        if (options.some(([value]) => value === target.style[property])) input.value = target.style[property];
        input.dataset.originalStyle = target.style[property];
        labeledControl(formatFields, label, input);
    });
    const size = document.createElement("input");
    size.type = "number";
    size.name = "fontSize";
    size.min = 8;
    size.max = 96;
    size.placeholder = style?.fontSize || "px";
    if (/^\d+px$/.test(target.style.fontSize)) size.value = parseInt(target.style.fontSize, 10);
    size.defaultValue = size.value;
    labeledControl(formatFields, "Font size (px)", size);
    colorField("Text color", "color", style?.color || target.style.color);
    if (target.matches("a") && (selected.matches('[data-email-block="button"],[data-email-block="video"]') ||
        (style && style.backgroundColor !== "rgba(0, 0, 0, 0)") || target.style.backgroundColor)) {
        colorField("Button color", "backgroundColor", style?.backgroundColor || target.style.backgroundColor);
    }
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
    inspectorTextNodes = [];
    const richBlock = selected && isRichBlock(selected);
    fields.replaceChildren();
    formatFields.replaceChildren();
    blockForm.hidden = !selected;
    find("email-selection-hint").hidden = Boolean(selected);
    if (!selected) return;
    showAlignment();
    const image = selected.matches("img");
    const link = blockLink(selected);
    const nodes = richBlock ? [] : textNodes(selected);
    if (!richBlock && !nodes.length && (selected.dataset.emailBlock === "text" || selected.matches(linkedBlocks))) {
        const empty = email.createTextNode("");
        formatTarget(selected).append(empty);
        nodes.push(empty);
    }
    inspectorTextNodes = nodes;
    const formatting = find("email-formatting");
    formatting.hidden = !nodes.length && !richBlock;
    if (nodes.length || richBlock) renderFormats();
    nodes.forEach((node, index) => field(nodes.length === 1 ? "Text" : `Text ${index + 1}`, `text-${index}`, node.data, true));
    if (!image && link && link.getAttribute("href") !== unsubscribe) field(selected.dataset.emailBlock === "video" ? "Video URL" : "Link URL", "href", link.getAttribute("href") || "");
    if (image) {
        field("Image URL", "src", selected.getAttribute("src") || "");
        field("Image description", "alt", selected.getAttribute("alt") || "");
        if (link?.getAttribute("href") !== unsubscribe) field("Image link URL (optional)", "href", link?.getAttribute("href") || "");
    }
    find("email-image-tools").hidden = !image;
    find("email-move-up").disabled = !movable(selected) || !movementNode(selected).previousElementSibling;
    find("email-move-down").disabled = !movable(selected) || !movementNode(selected).nextElementSibling;
    find("email-remove-block").disabled = selected.matches("td,th");
}

function record(nextHtml) {
    flushLiveHistory();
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
    find("builder-undo").disabled = !undo.length && liveStart === undefined;
    find("builder-redo").disabled = !redo.length;
}

function restore(value) {
    html = value;
    email = parse(html);
    selected = undefined;
    updateHistory();
    renderCanvas();
}

function serializeEmail() {
    return [...email.childNodes].map(node => {
        if (node.nodeType === Node.DOCUMENT_TYPE_NODE) return new XMLSerializer().serializeToString(node);
        if (node.nodeType === Node.COMMENT_NODE) return "<!--" + node.data + "-->";
        return node.outerHTML;
    }).join("\n");
}

function commit() {
    record(serializeEmail());
}

function recordLiveEdit() {
    const next = serializeEmail();
    if (next === html) return;
    liveStart ??= html;
    html = next;
    redo.length = 0;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(flushLiveHistory, 500);
    updateHistory();
}

function flushLiveHistory() {
    clearTimeout(liveTimer);
    if (liveStart === undefined) return;
    if (liveStart !== html) {
        undo.push(liveStart);
        if (undo.length > 50) undo.shift();
    }
    liveStart = undefined;
    updateHistory();
}

function createBlock(type) {
    const block = email.createElement(blockTags.get(type));
    block.dataset.emailBlock = type;
    if (type === "text") block.textContent = "Add your text here.";
    if (type === "image") {
        block.alt = "Add an image";
        block.style.cssText = "display:block;max-width:100%;height:auto;margin:16px 0;min-height:32px";
    }
    if (block.matches(linkedBlocks)) {
        const link = email.createElement("a");
        link.href = "#";
        if (type !== "link") {
            link.style.cssText = "display:inline-block;padding:12px 20px;background-color:#17617b;color:#fff;text-decoration:none;border-radius:6px";
        }
        if (type === "video") {
            const play = email.createElement("span");
            play.setAttribute("aria-hidden", "true");
            play.dataset.videoIcon = "";
            play.textContent = "▶ ";
            link.append(play);
        }
        link.append({button: "Button text", link: "Link text", video: "Watch video"}[type]);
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

function movementNode(block) {
    const link = block.matches("img") && block.closest("a");
    return link && link.childElementCount === 1 && link.firstElementChild === block && !link.textContent.trim() ? link : block;
}

function place(block, target, before) {
    const insertion = insertionTarget(target);
    const moved = movementNode(block);
    if (moved.contains(insertion)) return;
    if (insertion.matches("body,td,th")) insertion.append(moved);
    else if (before) insertion.before(moved);
    else insertion.after(moved);
    selected = block;
    if (isRichBlock(block)) focusAfterRender = block;
    commit();
}

function drag(event, value) {
    event.dataTransfer.clearData();
    event.dataTransfer.setData(dragType, value);
    event.dataTransfer.effectAllowed = value.startsWith("move:") ? "move" : "copy";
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
    select(selected, !blockForm.contains(document.activeElement) && !linkDialog.open);
    if (focusAfterRender && focusAfterRender === selected) {
        const editor = richEditor();
        if (editor) {
            editor.scrollIntoView({block: "nearest"});
            editor.focus({preventScroll: true});
            const range = doc.createRange();
            range.selectNodeContents(editor);
            const selection = doc.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }
    }
    focusAfterRender = undefined;
    doc.querySelectorAll("[" + marker + "]").forEach(item => {
        item.tabIndex = 0;
    });
    let pointerDrag;
    let suppressClick = false;
    doc.addEventListener("click", (event) => {
        event.preventDefault();
        if (suppressClick) return;
        const block = blockAt(itemAt(event));
        if (block && block !== selected) {
            select(block);
            if (isRichBlock(block)) renderedSelection()?.focus();
        }
    });
    doc.addEventListener("auxclick", (event) => event.preventDefault());
    doc.addEventListener("keydown", (event) => {
        const block = blockAt(itemAt(event));
        if (richEditor()) {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                openLinkDialog();
                return;
            }
            if (event.target.isContentEditable) return;
        }
        if (block && ["Enter", " "].includes(event.key)) {
            event.preventDefault();
            select(block);
            (richEditor() || fields.querySelector("input,textarea") || find("email-remove-block")).focus();
        }
    });
    doc.addEventListener("selectionchange", updateTextToolbar);
    doc.addEventListener("input", event => {
        if (event.target === richEditor()) syncRichText();
    });
    doc.addEventListener("paste", event => {
        if (!richEditor()?.contains(event.target)) return;
        event.preventDefault();
        const paste = doc.createElement("div");
        event.clipboardData.getData("text/plain").split(/\r\n|\n|\r/).forEach((line, index) => {
            if (index) paste.append(doc.createElement("br"));
            paste.append(line);
        });
        doc.execCommand("insertHTML", false, paste.innerHTML);
    });
    doc.addEventListener("beforeinput", event => {
        if (event.target === richEditor() && event.inputType === "insertParagraph") {
            event.preventDefault();
            doc.execCommand("insertLineBreak");
        }
    });
    doc.addEventListener("dragstart", event => event.preventDefault());
    doc.addEventListener("pointerdown", (event) => {
        suppressClick = false;
        const item = itemAt(event);
        const block = blockAt(item);
        if (event.button !== 0) return;
        if (block && isRichBlock(block)) {
            if (block !== selected) select(block);
            return;
        }
        if (event.pointerType === "touch" || !movable(block)) return;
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
        if (action === "add" && blockTags.has(id)) {
            setTimeout(() => place(createBlock(id), destination, before), 0);
        } else if (action === "move" && movable(visibleBlocks[Number(id)])) {
            const block = visibleBlocks[Number(id)];
            setTimeout(() => place(block, destination, before), 0);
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

function validVideoUrl(value) {
    try {
        return ["https:", "http:"].includes(new URL(value).protocol) && /^https?:\/\//i.test(value);
    } catch {
        return false;
    }
}

function updateLink(block, url) {
    const link = blockLink(block);
    if (link?.getAttribute("href") === unsubscribe) return;
    if (link) {
        if (url) link.setAttribute("href", url);
        else if (block.matches("img") && movementNode(block) === link) link.replaceWith(block);
        else link.removeAttribute("href");
    } else if (url && block.matches("img")) {
        const anchor = block.ownerDocument.createElement("a");
        anchor.setAttribute("href", url);
        block.before(anchor);
        anchor.append(block);
    }
}

function fieldError(input) {
    const value = input.value.trim();
    if (value === input.defaultValue) return "";
    if (input.name === "fontSize" && !input.validity.valid) return "Enter a font size between 8 and 96 pixels.";
    if (input.name === "href" && selected.dataset.emailBlock === "video" && !validVideoUrl(value)) {
        return "Enter a video URL starting with https:// or http://.";
    }
    if (input.name === "href" && !validLink(value)) return "Enter a valid link URL.";
    if (input.name === "src" && value && !/^(https?:\/\/|\/(?!\/))/i.test(value)) {
        return "Enter an image URL or choose an image from the Media Library.";
    }
    return "";
}

function updateField(input) {
    if (!input.name || !selected) return;
    input.setCustomValidity("");
    const error = fieldError(input);
    if (error) {
        input.setCustomValidity(error);
        return;
    }
    const rendered = renderedSelection();
    const value = input.value;
    if (input.name.startsWith("text-")) {
        const index = Number(input.name.slice(5));
        const nodes = rendered ? textNodes(rendered) : [];
        inspectorTextNodes[index].data = value;
        if (nodes.length === inspectorTextNodes.length) nodes[index].data = value;
        else renderCanvas(false);
    } else if (input.name === "href") {
        updateLink(selected, value.trim());
        if (rendered) updateLink(rendered, value.trim());
        else renderCanvas(false);
    } else if (input.name === "src" || input.name === "alt") {
        for (const image of [selected, rendered].filter(Boolean)) {
            if (input.name === "src" && !value.trim()) image.removeAttribute("src");
            else image.setAttribute(input.name, value.trim());
        }
        if (!rendered) renderCanvas(false);
    } else {
        const target = formatTarget(selected);
        const property = input.name;
        const style = property === "fontSize" && value ? value + "px" : value || input.dataset.originalStyle || "";
        target.style[property] = style;
        if (rendered) formatTarget(rendered).style[property] = style;
        else renderCanvas(false);
    }
    recordLiveEdit();
}

function renderedSelection() {
    const doc = canvas.contentDocument;
    return doc?.documentElement.dataset.canvasVersion === String(frameVersion)
        && doc.querySelector(`[${marker}="${visibleBlocks.indexOf(selected)}"]`);
}

function inlineContent(html) {
    return DOMPurify.sanitize(html, inlineOptions);
}

function richEditor() {
    const rendered = renderedSelection();
    return rendered?.isContentEditable ? rendered : undefined;
}

function syncRichText() {
    const editor = richEditor();
    if (!editor) return;
    selected.replaceChildren(inlineContent(editor.innerHTML));
    recordLiveEdit();
}

function updateTextToolbar() {
    const editor = richEditor();
    linkButton.disabled = !editor;
    textGrip.disabled = !editor || !movable(selected);
    for (const button of textCommands) {
        button.disabled = !editor;
        const pressed = editor && editor.ownerDocument.queryCommandState(button.dataset.textCommand);
        button.setAttribute("aria-pressed", String(Boolean(pressed)));
    }
}

function anchorAt(node) {
    return (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement).closest("a");
}

function selectionForLink() {
    const editor = richEditor();
    const selection = editor?.ownerDocument.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    const links = [...editor.querySelectorAll("a")].filter(anchor => range.intersectsNode(anchor));
    const current = anchorAt(range.startContainer);
    if (current && current === anchorAt(range.endContainer)) {
        return {range: range.cloneRange(), anchor: current};
    }
    if (range.collapsed || !range.toString().trim()) return;
    if (links.length) {
        message("Select unlinked words, or click inside an existing link to edit it.");
        return;
    }
    return {range: range.cloneRange()};
}

function openLinkDialog() {
    const editor = richEditor();
    if (!editor) return;
    linkSelection = selectionForLink();
    if (!linkSelection) {
        if (!editor.ownerDocument.getSelection()?.toString().trim()) {
            message("Highlight the words you want to link, or click inside an existing link.");
        }
        editor.focus();
        return;
    }
    linkUrl.setCustomValidity("");
    linkUrl.value = linkSelection.anchor?.getAttribute("href") || "";
    find("email-unlink").hidden = !linkSelection.anchor;
    const frame = canvas.getBoundingClientRect();
    const rect = linkSelection.range.getClientRects()[0] || editor.getBoundingClientRect();
    linkDialog.showModal();
    const box = linkDialog.getBoundingClientRect();
    const below = frame.top + rect.bottom + 8;
    const above = frame.top + rect.top - box.height - 8;
    const top = below + box.height <= window.innerHeight - 8 ? below : above;
    linkDialog.style.left = Math.max(8, Math.min(frame.left + rect.left, window.innerWidth - box.width - 8)) + "px";
    linkDialog.style.top = Math.max(8, Math.min(top, window.innerHeight - box.height - 8)) + "px";
    linkUrl.select();
}

// Split inline ancestors at the selection boundaries so linking across styles
// preserves their original scope and keeps the link inside the same paragraph.
function liftBoundary(boundary, root) {
    while (boundary.parentNode !== root) {
        const parent = boundary.parentNode;
        const suffix = parent.cloneNode(false);
        suffix.removeAttribute("id");
        while (boundary.nextSibling) suffix.append(boundary.nextSibling);
        parent.after(boundary);
        if (suffix.hasChildNodes()) boundary.after(suffix);
        if (!parent.hasChildNodes()) parent.remove();
    }
}

function wrapLink(range, url) {
    const editor = richEditor();
    const doc = editor.ownerDocument;
    const start = doc.createComment("");
    const end = doc.createComment("");
    const endRange = range.cloneRange();
    endRange.collapse(false);
    endRange.insertNode(end);
    range.collapse(true);
    range.insertNode(start);
    liftBoundary(end, editor);
    liftBoundary(start, editor);
    range.setStartAfter(start);
    range.setEndBefore(end);
    const link = doc.createElement("a");
    link.setAttribute("href", url);
    link.append(range.extractContents());
    range.insertNode(link);
    start.remove();
    end.remove();
    range.selectNodeContents(link);
}

function finishLink(remove = false) {
    const {range, anchor} = linkSelection;
    const url = linkUrl.value.trim();
    if (!remove && (!url || !validLink(url))) {
        linkUrl.setCustomValidity("Enter a valid link URL.");
        linkUrl.reportValidity();
        return;
    }
    flushLiveHistory();
    if (remove) {
        const children = [...anchor.childNodes];
        anchor.replaceWith(...children);
        if (children.length) {
            range.setStartBefore(children[0]);
            range.setEndAfter(children.at(-1));
        }
    } else if (anchor) {
        anchor.setAttribute("href", url);
        range.selectNodeContents(anchor);
    } else {
        wrapLink(range, url);
    }
    syncRichText();
    flushLiveHistory();
    linkDialog.close();
}

linkButton.addEventListener("click", openLinkDialog);
for (const button of [linkButton, ...textCommands]) {
    button.addEventListener("mousedown", event => event.preventDefault());
}
for (const button of textCommands) {
    button.addEventListener("click", () => {
        const editor = richEditor();
        if (!editor) return;
        editor.focus();
        editor.ownerDocument.execCommand(button.dataset.textCommand);
        syncRichText();
        updateTextToolbar();
    });
}
textGrip.addEventListener("dragstart", event => drag(event, "move:" + visibleBlocks.indexOf(selected)));
find("email-link-form").addEventListener("submit", event => {
    event.preventDefault();
    finishLink();
});
find("email-unlink").addEventListener("click", () => finishLink(true));
find("email-link-cancel").addEventListener("click", () => linkDialog.close());
linkUrl.addEventListener("input", () => linkUrl.setCustomValidity(""));
linkDialog.addEventListener("close", () => {
    const editor = richEditor();
    if (editor && linkSelection) {
        editor.focus();
        const selection = editor.ownerDocument.getSelection();
        selection.removeAllRanges();
        selection.addRange(linkSelection.range);
    }
    linkSelection = undefined;
});

blockForm.addEventListener("input", (event) => {
    // Image files and draft text links have their own handlers. Apply a typed image URL on change.
    if (event.target.name !== "src") updateField(event.target);
});
blockForm.addEventListener("change", (event) => {
    if (event.target.name === "src") updateField(event.target);
});
blockForm.addEventListener("submit", (event) => event.preventDefault());
alignmentButtons.forEach(button => button.addEventListener("click", () => {
    alignBlock(button.dataset.align);
    message("Alignment updated.");
}));

find("email-move-up").addEventListener("click", () => {
    const block = movementNode(selected);
    block.previousElementSibling.before(block);
    commit();
});
find("email-move-down").addEventListener("click", () => {
    const block = movementNode(selected);
    block.nextElementSibling.after(block);
    commit();
});
find("email-remove-block").addEventListener("click", () => {
    movementNode(selected).remove();
    selected = undefined;
    commit();
});
find("builder-undo").addEventListener("click", () => {
    flushLiveHistory();
    if (!undo.length) return;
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
    updateSaveButtons();
    message("Uploading image…");
    try {
        setImage(block, await uploadImage(api, csrf, file));
    } catch (error) {
        message(error.message);
    } finally {
        uploading = false;
        updateSaveButtons();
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
    if ([...email.querySelectorAll('[data-email-block="video"] a')].some(link => !validVideoUrl(link.getAttribute("href")))) {
        throw new Error("Enter a Video URL for each Video block.");
    }
    return html;
}

find("builder-source").addEventListener("click", () => {
    try {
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

function showPreviewLinks(value) {
    const links = find("builder-preview-links");
    const list = links.querySelector("ul");
    list.replaceChildren();
    links.open = false;
    parse(value).querySelectorAll("a[href]").forEach(anchor => {
        const href = anchor.getAttribute("href").trim();
        if (!/^(https?:\/\/|mailto:|tel:)/i.test(href) || !validLink(href)) return;
        const item = document.createElement("li");
        const link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `${anchor.textContent.trim() || anchor.querySelector("img")?.alt || "Linked image"} — ${href}`;
        item.append(link);
        list.append(item);
    });
    links.hidden = !list.childElementCount;
}

function openPreview(mobile, saved = false) {
    try {
        if (!saved && !blockForm.reportValidity()) return;
        const value = saved ? savedHtml : output();
        showPreviewLinks(value);
        preview.classList.toggle("mobile", mobile);
        find("builder-preview-name").textContent = saved ? "Saved email preview" : "Email preview";
        preview.showModal();
        if (saved) {
            previewFrame.src = savedPreview.dataset.url;
        } else {
            previewRequest.elements.html.value = value;
            previewRequest.requestSubmit();
        }
    } catch (error) {
        message(error.message);
    }
}
find("desktop-preview").addEventListener("click", () => openPreview(false));
find("mobile-preview").addEventListener("click", () => openPreview(true));
savedPreview?.addEventListener("click", () => openPreview(false, true));
preview.addEventListener("close", () => { previewFrame.src = "about:blank"; });

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || uploading || !blockForm.reportValidity()) return;
    try {
        htmlField.value = output();
        const submission = new FormData(form, event.submitter);
        message("Saving email…");
        saving = true;
        updateSaveButtons();
        const response = await fetch(form.action, {method: "POST", body: submission});
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.redirect) throw new Error(data.error || "The email could not be saved. Your edits are still open.");
        window.location.assign(data.redirect);
    } catch (error) {
        message(error.message);
        saving = false;
        updateSaveButtons();
    }
});
window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
        saving = false;
        updateSaveButtons();
    }
});

renderCanvas();
updateSaveButtons();
find("builder-source").disabled = false;
message("Click text to type directly in the email. Highlight words to format or link them.");

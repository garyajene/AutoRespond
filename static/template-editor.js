import {mediaRequest, uploadImage} from "./media-client.js";

const builder = document.querySelector("#email-builder");
const form = document.querySelector("#template-editor");
const htmlField = document.querySelector("#template-html");
const status = document.querySelector("#builder-status");
const save = document.querySelector("#builder-save");
const api = builder.dataset.mediaApi;
const csrf = form.elements.csrf.value;
const original = htmlField.value;
const preview = document.querySelector("#builder-preview");
const previewRequest = document.querySelector("#preview-request");
const sourceButton = document.querySelector("#builder-source");
const sourceDialog = document.querySelector("#builder-source-dialog");
const sourceField = document.querySelector("#builder-source-html");
const sourceError = document.querySelector("#builder-source-error");
const unsubscribe = "{{unsubscribe_url}}";
const emptyEmail = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#fff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td align="center" style="padding:24px"><h1>Your email heading</h1><p>Double-click to edit this text.</p></td></tr></table></body></html>`;

function message(text) {
    status.textContent = text;
}

function parseEmail(html) {
    return DOMPurify.sanitize(html, {
        WHOLE_DOCUMENT: true,
        RETURN_DOM: true,
        USE_PROFILES: {html: true},
        FORBID_TAGS: ["base", "iframe", "object", "embed", "form", "link", "meta", "script"],
    });
}

function emailStyles(doc) {
    return [...doc.querySelectorAll("head style")].map(node => node.textContent).join("\n");
}

function fileDrop(target, onFiles) {
    target.addEventListener("dragover", (event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    }, true);
    target.addEventListener("drop", (event) => {
        const files = [...event.dataTransfer.files];
        if (!files.length) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        onFiles(files, event.target);
    }, true);
}

function configureEditor() {
    const source = parseEmail(original || emptyEmail);
    const body = source.querySelector("body");
    const editor = grapesjs.init({
        container: "#builder-canvas",
        height: "min(72vh, 760px)",
        width: "100%",
        storageManager: false,
        telemetry: false,
        cssIcons: new URL("./vendor/email-builder/font-awesome/css/font-awesome.min.css", import.meta.url).pathname,
        noticeOnUnload: false,
        components: body.innerHTML,
        style: emailStyles(source),
        assetManager: {
            upload: false,
            uploadFile: (event) => uploadFiles([...(event.dataTransfer?.files || event.target.files)], false),
        },
        plugins: ["grapesjs-preset-newsletter"],
        pluginsOpts: {
            "grapesjs-preset-newsletter": {
                blocks: ["sect100", "sect50", "text", "text-sect", "image", "button", "link", "divider"],
                useCustomTheme: false,
                juiceOpts: {preserveMediaQueries: true, preserveFontFaces: true},
            },
        },
    });

    let sourceHtml = original;
    let initialMarkup;
    let initialStyles;
    let uploading = false;
    let previewMode;
    const imageInput = document.querySelector("#builder-upload");
    const wrapper = editor.getWrapper();
    function setBodyAttributes(element) {
        wrapper.setAttributes(Object.fromEntries([...element.attributes].filter(attr => attr.name !== "style")
            .map(attr => [attr.name, attr.value])));
        wrapper.setStyle(element.getAttribute("style") || {});
    }
    setBodyAttributes(body);

    function rememberCanvas() {
        initialMarkup = editor.getHtml();
        initialStyles = editor.getCss();
    }

    function addAsset(item) {
        return editor.AssetManager.add({src: item.url, name: item.filename, type: "image"});
    }

    function insertImage(item, target = editor.getSelected()) {
        if (target?.is("image")) {
            target.addAttributes({src: item.url, alt: item.filename});
            return;
        }
        const parent = target?.parent();
        const insideTable = parent && /^(table|tbody|thead|tfoot|tr)$/i.test(parent.get("tagName"));
        const component = {
            type: "image", attributes: {src: item.url, alt: item.filename, width: "480"},
            style: {display: "block", width: "100%", "max-width": "480px", height: "auto"},
        };
        const added = parent && !insideTable
            ? parent.append(component, {at: target.index() + 1})
            : wrapper.append(component);
        if (added[0]) editor.select(added[0]);
    }

    async function uploadFiles(files, insert = true, target) {
        if (!files.length || uploading || saving) return;
        uploading = true;
        save.disabled = true;
        const selected = target || editor.getSelected();
        let complete = 0;
        const failures = [];
        for (const file of files) {
            message(`Uploading ${file.name}…`);
            try {
                const item = await uploadImage(api, csrf, file);
                addAsset(item);
                if (insert) insertImage(item, complete ? editor.getSelected() : selected);
                complete++;
            } catch (error) {
                failures.push(`${file.name}: ${error.message}`);
            }
        }
        message([complete ? `Uploaded ${complete} image${complete === 1 ? "" : "s"}.` : "", ...failures].filter(Boolean).join(" "));
        uploading = false;
        save.disabled = false;
        imageInput.value = "";
    }

    editor.on("load", () => {
        const panels = editor.Panels;
        panels.removeButton("options", "export-template");
        panels.removeButton("options", "gjs-open-import-template");
        editor.runCommand("open-blocks");
        rememberCanvas();
        editor.clearDirtyCount();
        save.disabled = false;
        sourceButton.disabled = false;
        message("Drag blocks into the email, double-click text to edit, or drop an image onto the canvas.");
        const connectCanvasDrop = () => {
            const canvas = editor.Canvas.getDocument();
            if (canvas && !canvas.documentElement.dataset.fileDrop) {
                canvas.documentElement.dataset.fileDrop = "ready";
                fileDrop(canvas, (files, node) => {
                    const components = wrapper.find("*");
                    for (let element = node; element && element !== canvas.body; element = element.parentElement) {
                        const target = components.find(component => component.getEl() === element);
                        if (target) return uploadFiles(files, true, target);
                    }
                    return uploadFiles(files);
                });
            }
        };
        connectCanvasDrop();
        editor.on("canvas:frame:load:body", connectCanvasDrop);
    });

    fileDrop(builder, (files) => uploadFiles(files));
    imageInput.addEventListener("change", () => uploadFiles([...imageInput.files]));
    builder.querySelectorAll("[data-builder-panel]").forEach((button) => {
        button.addEventListener("click", () => {
            const panel = button.dataset.builderPanel;
            const panelButton = editor.Panels.getButton("views", panel);
            if (panelButton) panelButton.set("active", true);
            else editor.runCommand(panel);
            if (button.dataset.builderPanel === "open-sm" && !editor.getSelected()) {
                message("Select a block to change its font, colors, dimensions, or spacing.");
            }
        });
    });
    document.querySelector("#builder-undo").addEventListener("click", () => editor.UndoManager.undo());
    document.querySelector("#builder-redo").addEventListener("click", () => editor.UndoManager.redo());
    document.querySelector("#builder-link").addEventListener("click", () => {
        let component = editor.getSelected();
        while (component && component !== wrapper && !component.is("link")) component = component.parent();
        if (!component?.is("link")) {
            message("Select a link or button in the email, then choose Edit link.");
            return;
        }
        const current = component.getAttributes().href || "";
        if (current === unsubscribe) {
            message("AutoSponder fills this unsubscribe link for each recipient.");
            return;
        }
        const url = window.prompt("Link URL", current);
        if (url === null) return;
        if (!/^(https?:\/\/|mailto:|tel:|#)/i.test(url.trim())) {
            message("Enter an HTTP, HTTPS, mailto, or tel destination.");
            return;
        }
        component.addAttributes({href: url.trim()});
        message("Link updated.");
    });
    document.querySelector("#builder-assets").addEventListener("click", async () => {
        const selected = editor.getSelected();
        try {
            const {images} = await mediaRequest(api);
            editor.AssetManager.getAll().reset();
            images.forEach(addAsset);
            editor.AssetManager.open({
                types: ["image"],
                select(asset, complete) {
                    if (!complete) return;
                    insertImage({url: asset.getSrc(), filename: asset.get("name") || "Email image"}, selected);
                    editor.AssetManager.close();
                },
            });
        } catch (error) {
            message(error.message);
        }
    });

    function renderEmail() {
        if (sourceHtml && editor.getHtml() === initialMarkup && editor.getCss() === initialStyles) return sourceHtml;
        const inlined = editor.runCommand("gjs-get-inlined-html", {
            juiceOpts: {preserveMediaQueries: true, preserveFontFaces: true},
        });
        if (typeof inlined !== "string" || !inlined.trim()) throw new Error("The email is empty. Add a block before saving.");
        const doc = parseEmail(inlined);
        const content = doc.querySelector("body");
        for (const [name, value] of Object.entries(wrapper.getAttributes())) {
            if (!["id", "style", "contenteditable"].includes(name) && typeof value === "string") {
                content.setAttribute(name, value);
            }
        }
        for (const [name, value] of Object.entries(wrapper.getStyle())) {
            content.style.setProperty(name, value);
        }
        if (!content.innerHTML.includes(unsubscribe)) {
            const footer = doc.ownerDocument.createElement("p");
            footer.setAttribute("style", "text-align:center;font:13px Arial,sans-serif");
            const link = doc.ownerDocument.createElement("a");
            link.setAttribute("href", unsubscribe);
            link.textContent = "Unsubscribe";
            footer.append(link);
            content.append(footer);
        }
        const renderedHead = doc.querySelector("head");
        const contents = renderedHead.innerHTML;
        renderedHead.innerHTML = '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">';
        renderedHead.insertAdjacentHTML("beforeend", contents);
        const licenseNotice = sourceHtml.match(/<!--\s*MIT License[\s\S]*?-->/)?.[0] || "";
        return "<!doctype html>\n" + licenseNotice + "\n" + doc.outerHTML;
    }

    function checkSize(html) {
        if (html.length > 500000) throw new Error("The email is too large. Upload images to the Media Library instead of pasting image data.");
        return html;
    }

    function output() {
        return checkSize(renderEmail());
    }

    sourceButton.addEventListener("click", () => {
        try {
            if (uploading || saving) return;
            sourceField.value = output();
            sourceError.hidden = true;
            sourceDialog.showModal();
        } catch (error) {
            message(error.message);
        }
    });
    document.querySelector("#builder-source-cancel").addEventListener("click", () => sourceDialog.close());
    document.querySelector("#builder-source-form").addEventListener("submit", (event) => {
        event.preventDefault();
        try {
            const html = checkSize(sourceField.value);
            if (!html.trim()) throw new Error("Enter the email HTML.");
            if (html !== output()) {
                const doc = parseEmail(html);
                const newBody = doc.querySelector("body");
                if (!newBody.innerHTML.trim()) throw new Error("The HTML must contain email content.");
                editor.select(null);
                editor.setComponents(newBody.innerHTML);
                editor.setStyle(emailStyles(doc));
                setBodyAttributes(newBody);
                sourceHtml = html;
                rememberCanvas();
                editor.UndoManager.clear();
                message("HTML applied. Choose Save template to keep your changes.");
            }
            sourceDialog.close();
        } catch (error) {
            sourceError.textContent = error.message;
            sourceError.hidden = false;
        }
    });

    function openPreview(mode) {
        try {
            previewRequest.elements.html.value = output();
            previewMode = editor.getDevice();
            editor.setDevice(mode);
            preview.classList.toggle("mobile", mode === "Mobile portrait");
            preview.showModal();
            previewRequest.requestSubmit();
        } catch (error) {
            message(error.message);
        }
    }
    document.querySelector("#desktop-preview").addEventListener("click", () => openPreview("Desktop"));
    document.querySelector("#mobile-preview").addEventListener("click", () => openPreview("Mobile portrait"));
    preview.addEventListener("close", () => editor.setDevice(previewMode || "Desktop"));
    let saving = false;
    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (saving) return;
        try {
            if (uploading) throw new Error("Wait for the image upload to finish.");
            htmlField.value = output();
            message("Saving email…");
            save.disabled = true;
            saving = true;
            const response = await fetch(form.action, {method: "POST", body: new FormData(form)});
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.redirect) {
                throw new Error(data.error || "The email could not be saved. Your edits are still open.");
            }
            window.location.assign(data.redirect);
        } catch (error) {
            message(error.message);
            save.disabled = uploading;
            saving = false;
        }
    });
    window.addEventListener("pageshow", (event) => {
        if (event.persisted) {
            saving = false;
            save.disabled = uploading;
        }
    });
}

try {
    configureEditor();
} catch (error) {
    message(`The visual editor could not start. ${error.message}`);
}

const htmlField = document.querySelector("#template-html");
const visualFields = document.querySelector("#visual-fields");
const previewRequest = document.querySelector("#preview-request");
const unsubscribeToken = "{{unsubscribe_url}}";
const hexColor = /#(?:[\da-f]{6}|[\da-f]{3})(?![\da-f])/gi;

function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
}

function field(parent, title, value, onChange, type = "text") {
    const label = element("label", title);
    const control = element(type === "multiline" ? "textarea" : "input");
    if (type === "multiline") {
        control.rows = 2;
    } else {
        control.type = type;
    }
    control.value = value;
    control.addEventListener("input", () => onChange(control.value));
    label.append(control);
    parent.append(label);
    return control;
}

function group(title) {
    const container = element("details");
    container.append(element("summary", title));
    visualFields.append(container);
    return container;
}

function serialize(email) {
    return Array.from(email.childNodes, (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) return node.outerHTML;
        return new XMLSerializer().serializeToString(node);
    }).join("\n");
}

function outlookButton(link) {
    for (let node = link?.previousSibling; node; node = node.previousSibling) {
        if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) continue;
        if (node.nodeType !== Node.COMMENT_NODE) break;
        if (/<v:roundrect\b/i.test(node.data)) return node;
    }
    return null;
}

function escapedText(value) {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function displayColors(email, changed) {
    const colors = new Map();
    const sources = [];
    const colorKey = (hex) => hex.length === 4
        ? "#" + [...hex.slice(1).toLowerCase()].map((digit) => digit.repeat(2)).join("")
        : hex.toLowerCase();
    function addSource(original, apply) {
        for (const match of original.matchAll(hexColor)) {
            const key = colorKey(match[0]);
            colors.set(key, key);
        }
        sources.push({original, apply});
    }
    for (const node of email.querySelectorAll("[style], [bgcolor], [color], style")) {
        for (const name of ["style", "bgcolor", "color"]) {
            if (node.hasAttribute(name)) {
                addSource(node.getAttribute(name), (value) => node.setAttribute(name, value));
            }
        }
        if (node.matches("style")) addSource(node.textContent, (value) => { node.textContent = value; });
    }
    const comments = email.createTreeWalker(email, NodeFilter.SHOW_COMMENT);
    while (comments.nextNode()) {
        const comment = comments.currentNode;
        if (/<v:roundrect\b/i.test(comment.data)) {
            for (const match of comment.data.matchAll(hexColor)) {
                const key = colorKey(match[0]);
                colors.set(key, key);
            }
        }
    }
    if (!colors.size) return;
    const panel = group("Colors");
    for (const original of colors.keys()) {
        field(panel, original, original, (value) => {
            const previous = colors.get(original);
            colors.set(original, value);
            for (const source of sources) {
                source.apply(source.original.replace(hexColor, (hex) => colors.get(colorKey(hex))));
            }
            const outlook = email.createTreeWalker(email, NodeFilter.SHOW_COMMENT);
            while (outlook.nextNode()) {
                const comment = outlook.currentNode;
                if (/<v:roundrect\b/i.test(comment.data)) {
                    comment.data = comment.data.replace(hexColor, (hex) => colorKey(hex) === previous ? value : hex);
                }
            }
            changed();
        }, "color");
    }
}

function displayImages(email, changed) {
    const panel = group("Images");
    function imageFields(image, index) {
        field(panel, `Image ${index} URL`, image.getAttribute("src") || "", (value) => {
            if (value.trim()) image.setAttribute("src", value.trim());
            else image.removeAttribute("src");
            changed();
        });
        field(panel, `Image ${index} description`, image.alt, (value) => {
            image.alt = value;
            changed();
        });
    }
    const images = [...email.querySelectorAll("img")];
    images.forEach((image, index) => imageFields(image, index + 1));
    const add = element("button", "Add image");
    add.type = "button";
    add.className = "quiet";
    add.addEventListener("click", () => {
        const image = email.createElement("img");
        image.alt = "";
        image.setAttribute("width", "552");
        image.setAttribute("style", "display:block;width:100%;max-width:552px;height:auto;margin:16px auto;");
        const heading = email.querySelector("h1, h2");
        if (heading) heading.after(image);
        else email.body.prepend(image);
        images.push(image);
        add.remove();
        imageFields(image, images.length);
        panel.append(add);
        panel.querySelectorAll("input")[images.length * 2 - 2].focus();
    });
    panel.append(add);
}

function displayLinks(email, changed) {
    const panel = group("Buttons and links");
    const links = [...email.querySelectorAll("a[href]")]
        .filter((link) => link.getAttribute("href") !== unsubscribeToken);

    function linkField(link, index) {
        return field(panel, link.textContent.trim() || `Link ${index}`, link.getAttribute("href"), (value) => {
            const url = value.trim();
            link.setAttribute("href", url);
            const outlook = outlookButton(link);
            if (outlook) {
                outlook.data = outlook.data.replace(/(\bhref\s*=\s*)(["'])(.*?)\2/i, (_full, prefix) =>
                    `${prefix}"${escapedText(url).replaceAll('"', "&quot;")}"`);
            }
            changed();
        });
    }
    links.forEach((link, index) => linkField(link, index + 1));
    const actions = element("div");
    actions.className = "fields";
    for (const style of ["link", "button"]) {
        const add = element("button", `Add ${style}`);
        add.type = "button";
        add.className = "quiet";
        add.addEventListener("click", () => {
            const link = email.createElement("a");
            link.setAttribute("href", "https://example.com");
            link.textContent = style === "button" ? "Learn more" : "Read more";
            if (style === "button") {
                link.setAttribute("style", "display:inline-block;padding:12px 20px;background:#174c66;color:#ffffff;text-decoration:none;border-radius:4px;");
            }
            const row = email.createElement("p");
            row.setAttribute("style", "margin:18px 0;text-align:center;");
            row.append(link);
            const footer = email.querySelector(`a[href="${unsubscribeToken}"]`);
            const paragraph = footer?.closest("p");
            if (paragraph) paragraph.before(row);
            else if (footer) footer.before(row);
            else email.body.append(row);
            links.push(link);
            const index = links.length;
            actions.remove();
            field(panel, `New ${style} ${index} text`, link.textContent, (value) => {
                link.textContent = value;
                changed();
            });
            const urlField = linkField(link, index);
            if (style === "button") {
                field(panel, `New button ${index} color`, "#174c66", (value) => {
                    link.style.backgroundColor = value;
                    changed();
                }, "color");
            }
            panel.append(actions);
            urlField.focus();
            changed();
        });
        actions.append(add);
    }
    panel.append(actions);
}

function displayFields() {
    const email = new DOMParser().parseFromString(htmlField.value, "text/html");
    const changed = () => { htmlField.value = serialize(email); };
    visualFields.replaceChildren();

    const walker = email.createTreeWalker(email.body, NodeFilter.SHOW_TEXT);
    let index = 0;
    const copy = group("Text");
    copy.open = true;
    while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent.trim() || node.parentElement.closest("script, style, textarea")) continue;
        const value = node.textContent.trim();
        const label = `Text ${++index}: ${value.length > 48 ? value.slice(0, 48) + "…" : value}`;
        const leading = node.textContent.match(/^\s*/)[0];
        const trailing = node.textContent.match(/\s*$/)[0];
        const outlook = outlookButton(node.parentElement.closest("a"));
        let current = value;
        field(copy, label, value, (replacement) => {
            node.textContent = leading + replacement + trailing;
            if (outlook) {
                outlook.data = outlook.data.replace(/(<center\b[^>]*>)([\s\S]*?)(<\/center>)/i,
                    (full, opening, content, closing) => current && content.includes(escapedText(current))
                        ? opening + content.replace(escapedText(current), () => escapedText(replacement)) + closing
                        : full);
                current = replacement;
            }
            changed();
        }, "multiline");
    }
    displayLinks(email, changed);
    displayImages(email, changed);
    displayColors(email, changed);
}

htmlField.addEventListener("change", displayFields);
document.querySelector("#refresh-template-preview").addEventListener("click", () => {
    previewRequest.elements.html.value = htmlField.value;
    previewRequest.requestSubmit();
});
displayFields();

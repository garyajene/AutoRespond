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
    if (!colors.size) return;
    const panel = group("Colors");
    for (const original of colors.keys()) {
        field(panel, original, original, (value) => {
            colors.set(original, value);
            for (const source of sources) {
                source.apply(source.original.replace(hexColor, (hex) => colors.get(colorKey(hex))));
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
        field(copy, label, value, (replacement) => {
            node.textContent = leading + replacement + trailing;
            changed();
        }, "multiline");
    }
    const links = [...email.querySelectorAll("a[href]")]
        .filter((link) => link.getAttribute("href") !== unsubscribeToken);
    if (links.length) {
        const panel = group("Links");
        links.forEach((link, position) => {
            field(panel, link.textContent.trim() || `Link ${position + 1}`, link.getAttribute("href"), (value) => {
                link.setAttribute("href", value.trim());
                changed();
            });
        });
    }
    displayImages(email, changed);
    displayColors(email, changed);
}

htmlField.addEventListener("change", displayFields);
document.querySelector("#refresh-template-preview").addEventListener("click", () => {
    previewRequest.elements.html.value = htmlField.value;
    previewRequest.requestSubmit();
});
displayFields();

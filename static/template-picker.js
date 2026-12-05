const picker = document.querySelector("#template-picker");
const choice = document.querySelector("#choose-template");

if (picker) {
    const frame = picker.querySelector("iframe");
    let select;

    document.querySelectorAll("[data-browse-templates]").forEach((button) => {
        button.addEventListener("click", () => {
            select = button.closest(".template-select").querySelector("select");
            frame.src = button.dataset.gallery || picker.dataset.gallery;
            picker.showModal();
        });
    });
    picker.addEventListener("close", () => {
        select = null;
        frame.removeAttribute("src");
    });
    window.addEventListener("message", (event) => {
        const data = event.data;
        if (!picker.open || event.origin !== window.location.origin || event.source !== frame.contentWindow ||
            data?.type !== "autosponder-template-selected" || typeof data.id !== "string" ||
            !/^\d+$/.test(data.id) || typeof data.name !== "string") return;

        if (![...select.options].some((option) => option.value === data.id)) {
            select.add(new Option(data.name, data.id));
        }
        select.value = data.id;
        picker.close();
        select.focus();
    });
}

if (choice) {
    const selectTemplate = () => window.parent.postMessage({
        type: "autosponder-template-selected",
        id: choice.dataset.id,
        name: choice.dataset.name,
    }, window.location.origin);
    choice.addEventListener("click", selectTemplate);
    if (window.parent !== window) selectTemplate();
}

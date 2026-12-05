const importForm = document.querySelector("#csv-import-form");
const importButton = importForm.querySelector("button[type=submit]");
const importStatus = importForm.querySelector("[role=status]");

importForm.addEventListener("submit", (event) => {
    if (importButton.disabled) {
        event.preventDefault();
        return;
    }
    importButton.disabled = true;
    importButton.textContent = "Importing...";
    importStatus.textContent = "Importing...";
});

window.addEventListener("pageshow", () => {
    importButton.disabled = false;
    importButton.textContent = "Import contacts";
    importStatus.textContent = "";
});

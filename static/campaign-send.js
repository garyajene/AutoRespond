const form = document.querySelector("#campaign-send");
const button = form.querySelector("button");
const result = document.querySelector("#campaign-send-result");

form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    result.textContent = "Sending…";
    try {
        let progress;
        do {
            const response = await fetch(form.action, {method: "POST", body: new FormData(form)});
            progress = await response.json().catch(() => null);
            if (!progress) throw new Error("Could not read send progress. Check your sign-in and try again.");
            if (!response.ok) throw new Error(progress.error || "Sending paused. Try again.");
            form.elements.start.value = "0";
            result.textContent = `Accepted by SES: ${progress.accepted}. Failed: ${progress.failed}. Skipped: ${progress.skipped}. Remaining: ${progress.remaining}.`;
        } while (progress.remaining && !progress.uncertain);
        if (progress.uncertain) {
            result.textContent += ` SES status unknown for ${progress.uncertain}. Check email history before retrying.`;
        }
    } catch (error) {
        result.textContent = error.message;
        button.disabled = false;
    }
});

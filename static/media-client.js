export async function mediaRequest(url, form) {
    const response = await fetch(url, form ? {method: "POST", body: form} : {});
    const data = await response.json().catch(() => ({}));
    if (!response.ok || response.redirected) {
        throw new Error(data.error || "The media library is unavailable. Try again or sign in again.");
    }
    return data;
}

export async function uploadImage(url, csrf, file) {
    if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} exceeds 5 MB.`);
    const form = new FormData();
    form.set("csrf", csrf);
    form.set("image", file);
    return (await mediaRequest(url, form)).image;
}

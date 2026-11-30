/**
 * Photos and scans of records (1.5.0, backend routes/attachments.js): a
 * prescription's scanned pages, a product's photo, the receipt logo. The
 * pictures are shrunk on this PC first (utils/images.js); the server keeps
 * them as files beside the data, with backups of their own.
 */
import { api } from "../api/client";
import { blobToBase64 } from "../utils/images";

/** A record's photos, oldest first */
export async function listAttachments(entityType, entityId) {
	const response = await api.get("/attachments", { entity_type: entityType, entity_id: entityId });
	return response.data || [];
}

/**
 * Save a picture for a record. picture: { file, thumbnail } Blobs (from
 * preparePicture); fileName: the name it had, if any.
 */
export async function uploadAttachment({ entityType, entityId, kind, picture, fileName = null }) {
	const response = await api.post("/attachments", {
		entity_type: entityType,
		entity_id: entityId,
		...(kind ? { kind } : {}),
		data: await blobToBase64(picture.file),
		...(picture.thumbnail ? { thumbnail: await blobToBase64(picture.thumbnail) } : {}),
		...(fileName ? { file_name: fileName } : {}),
	});
	return response.data;
}

/** Remove a picture (409 ATTACHMENT_LOCKED: a dispensed prescription's scan) */
export async function removeAttachment(id) {
	const response = await api.delete(`/attachments/${id}`);
	return response.data;
}

// Pictures already loaded, as object URLs: a picture never changes
const loaded = new Map();

/**
 * An object URL of a picture (or its preview) for <img src>. A picture that
 * isn't on this PC throws with code ATTACHMENT_FILE_MISSING.
 */
export async function attachmentUrl(id, { thumbnail = false } = {}) {
	const key = `${id}:${thumbnail ? "thumbnail" : "file"}`;
	if (!loaded.has(key)) {
		const request = api
			.getBlob(`/attachments/${encodeURIComponent(id)}/${thumbnail ? "thumbnail" : "file"}`)
			.then((blob) => URL.createObjectURL(blob));
		loaded.set(key, request);
		request.catch(() => loaded.delete(key));
	}
	return loaded.get(key);
}

export default { listAttachments, uploadAttachment, removeAttachment, attachmentUrl };

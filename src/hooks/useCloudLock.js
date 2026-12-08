/**
 * Can products, pack sizes, categories, branches, recalls and the pharmacy's
 * settings be changed from this PC? On a PC that joined the cloud they are
 * saved on the cloud first (backend/src/services/cloudFirst.js), so they are
 * locked while it can't reach the cloud or has stopped syncing; the screens
 * show why (CloudLockNotice) and keep their Save buttons off. Asked again
 * every 30 seconds (the PC syncs every 15). Never locked on the cloud itself,
 * nor when the PC can't be asked: the server still refuses what it must.
 *
 * { throughCloud, locked, code, message }
 */
import { useEffect, useState } from "react";
import { getCloudLock } from "@/services/cloudLink";
import { isCloud } from "@/api/cloud";

export const UNLOCKED = Object.freeze({ throughCloud: false, locked: false, code: null, message: null });

export const CLOUD_LOCK_REFRESH_MS = 30 * 1000;

export function useCloudLock() {
	const [lock, setLock] = useState(UNLOCKED);

	useEffect(() => {
		if (isCloud()) return undefined;
		let alive = true;
		const load = () => {
			getCloudLock()
				.then((state) => {
					if (alive) setLock(state && typeof state === "object" ? { ...UNLOCKED, ...state } : UNLOCKED);
				})
				.catch(() => {
					if (alive) setLock(UNLOCKED);
				});
		};
		load();
		const timer = setInterval(load, CLOUD_LOCK_REFRESH_MS);
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, []);

	return lock;
}

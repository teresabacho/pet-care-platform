type OriginCallback = (err: Error | null, allow?: boolean) => void;

// CORS for Socket.IO gateways. The decorator options are evaluated when the class is
// defined, before ConfigModule has loaded .env, so the allowed origin is read lazily
// per handshake instead of being fixed at import time.
export const wsCorsOptions = {
    credentials: true,
    origin: (origin: string | undefined, callback: OriginCallback): void => {
        const allowed = (process.env.FRONTEND_URL ?? 'http://localhost:5173')
            .split(',')
            .map((o) => o.trim());
        // No Origin header = not a browser (GPS emulator CLI, tests, trackers): CORS does not apply.
        callback(null, !origin || allowed.includes(origin));
    },
};

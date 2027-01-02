export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

    const { url, format = 'mp4' } = req.query;

    if (!url || typeof url !== 'string') {
        return res.status(400).json({ error: 'URL wajib diisi!' });
    }

    if (!['mp4', 'mp3'].includes(format)) {
        return res.status(400).json({ error: 'Format harus MP4 atau MP3.' });
    }

    try {
        let inputUrl = url.trim();
        const extracted = inputUrl.match(/https?:\/\/(?:www\.|m\.|vm\.|vt\.|v\.)?tiktok\.com\/[^\s<>"']+/i);
        if (extracted) inputUrl = extracted[0].replace(/[),.;]+$/, '');

        let parsed;
        try {
            parsed = new URL(inputUrl);
        } catch {
            return res.status(400).json({ error: 'URL TikTok tidak valid.' });
        }

        const host = parsed.hostname.toLowerCase();
        const isTikTokHost = host === 'tiktok.com' || host.endsWith('.tiktok.com');
        if (!isTikTokHost || !['https:', 'http:'].includes(parsed.protocol)) {
            return res.status(400).json({ error: 'URL harus berasal dari TikTok.' });
        }

        const originalUrl = parsed.toString();
        const isShortLink = ['vm.tiktok.com', 'vt.tiktok.com', 'v.tiktok.com'].includes(host);
        const normalizedUrl = isShortLink
            ? originalUrl
            : `https://www.tiktok.com${parsed.pathname}`;

        const requestHeaders = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
            'Accept': 'application/json'
        };

        // Keep retries inside the Vercel function's 30-second execution window.
        const requestDeadline = Date.now() + 27000;

        async function fetchWithTimeout(endpoint, options = {}) {
            const remaining = requestDeadline - Date.now();
            if (remaining <= 500) throw new Error('TikWM request budget exhausted');

            const controller = new AbortController();
            const timeoutMs = Math.min(7000, remaining - 250);
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const response = await fetch(endpoint, {
                    ...options,
                    signal: controller.signal
                });
                const body = await response.text();
                let result = null;
                try {
                    result = JSON.parse(body);
                } catch {
                    // The provider may return an HTML error page instead of JSON.
                }
                return {
                    ok: response.ok,
                    status: response.status,
                    contentType: response.headers.get('content-type') || '',
                    result
                };
            } finally {
                clearTimeout(timer);
            }
        }

        async function requestTikwmGet(targetUrl) {
            const endpoint = `https://www.tikwm.com/api/?url=${encodeURIComponent(targetUrl)}&hd=1`;
            return fetchWithTimeout(endpoint, {
                method: 'GET',
                headers: {
                    ...requestHeaders,
                    'Referer': 'https://www.tikwm.com/'
                }
            });
        }

        async function requestTikwmPost(targetUrl) {
            return fetchWithTimeout('https://www.tikwm.com/api/', {
                method: 'POST',
                headers: {
                    ...requestHeaders,
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    'Referer': 'https://www.tikwm.com/'
                },
                body: new URLSearchParams({ url: targetUrl, hd: '1' })
            });
        }

        // Try supported request variants, but never exceed the function time budget.
        const attempts = [() => requestTikwmGet(normalizedUrl)];
        if (originalUrl !== normalizedUrl) attempts.push(() => requestTikwmGet(originalUrl));
        attempts.push(() => requestTikwmPost(normalizedUrl));
        if (originalUrl !== normalizedUrl) attempts.push(() => requestTikwmPost(originalUrl));

        let upstream = null;
        let lastFailure = null;

        for (const attempt of attempts) {
            if (Date.now() >= requestDeadline - 500) break;
            try {
                const candidate = await attempt();
                if (candidate.result?.code === 0 && candidate.result?.data) {
                    upstream = candidate;
                    break;
                }
                lastFailure = candidate;
            } catch (error) {
                lastFailure = error;
                console.warn('TikWM attempt failed:', error?.name || 'RequestError');
            }
        }

        if (!upstream) {
            if (lastFailure && !(lastFailure instanceof Error)) {
                console.error('TikWM returned an unusable response:', {
                    status: lastFailure.status,
                    contentType: lastFailure.contentType
                });
            } else {
                console.error('TikWM request failed:', lastFailure?.name || 'UnknownError');
            }
            return res.status(502).json({
                error: 'Layanan TikTok belum bisa memproses video saat ini. Coba lagi nanti atau gunakan link video lain.'
            });
        }

        const data = upstream.result.data;
        const mediaUrl = format === 'mp3'
            ? (data.music || data.music_info?.play)
            : (data.hdplay || data.play);

        if (typeof mediaUrl !== 'string' || !/^https?:\/\//i.test(mediaUrl)) {
            return res.status(404).json({
                error: `URL ${format.toUpperCase()} tidak ditemukan dari layanan TikTok.`
            });
        }

        const title = String(data.title || 'TikTok');
        const safeTitle = title.trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'TikTok';
        const duration = Number(data.duration ?? data.video?.duration ?? 0) || 0;

        return res.status(200).json({
            success: true,
            platform: 'tiktok',
            format,
            media_url: mediaUrl,
            title,
            author: data.author?.unique_id ? `@${data.author.unique_id}` : '@unknown',
            duration,
            filename: `${safeTitle}.${format}`
        });
    } catch (error) {
        console.error('TikTok API error:', error?.name || 'UnknownError');
        return res.status(500).json({
            error: 'Server mengalami kendala saat memproses TikTok. Coba lagi beberapa saat.'
        });
    }
}

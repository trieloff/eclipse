/**
 * Live / forecast cloud cover for eclipse day via Open-Meteo (no API key).
 * https://open-meteo.com/
 *
 * Point forecasts are cached by 0.25° cell. Open-Meteo's free forecast
 * horizon is ~16 days — beyond that we surface a clear "not yet" state
 * so the climatology layer remains the primary signal.
 */

const FORECAST_HORIZON_DAYS = 16;
const cache = new Map();

export function cloudClass(pct) {
    if (!Number.isFinite(pct)) return 'cloud-3';
    if (pct < 16) return 'cloud-0';
    if (pct < 33) return 'cloud-1';
    if (pct < 50) return 'cloud-2';
    if (pct < 66) return 'cloud-3';
    if (pct < 83) return 'cloud-4';
    return 'cloud-5';
}

export function daysUntil(dateStr) {
    const target = Date.parse(`${dateStr}T12:00:00Z`);
    if (!Number.isFinite(target)) return Infinity;
    return Math.ceil((target - Date.now()) / 86_400_000);
}

export function forecastHorizonOk(dateStr, horizonDays = FORECAST_HORIZON_DAYS) {
    return daysUntil(dateStr) <= horizonDays;
}

function cacheKey(lat, lon, dateStr) {
    // Match the climate grid resolution so hover + lock share a cell.
    const qLat = (Math.round(lat * 4) / 4).toFixed(2);
    const qLon = (Math.round(lon * 4) / 4).toFixed(2);
    return `${qLat},${qLon},${dateStr}`;
}

function pickHourIndex(times, targetIso) {
    if (!times?.length) return -1;
    const targetMs = Date.parse(
        targetIso?.endsWith?.('Z') || targetIso?.includes?.('+') || targetIso?.includes?.('T')
            ? (targetIso.endsWith('Z') || /[+-]\d\d:\d\d$/.test(targetIso) ? targetIso : `${targetIso}Z`)
            : `${targetIso}Z`
    );
    const fallback = Number.isFinite(targetMs) ? targetMs : Date.parse(`${times[0]}Z`);
    let best = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < times.length; i += 1) {
        const t = times[i];
        const ms = Date.parse(t.endsWith('Z') || /[+-]\d\d:\d\d$/.test(t) ? t : `${t}Z`);
        if (!Number.isFinite(ms)) continue;
        const diff = Math.abs(ms - fallback);
        if (diff < bestDiff) {
            bestDiff = diff;
            best = i;
        }
    }
    return best;
}

/**
 * @param {number} lat
 * @param {number} lon
 * @param {string} eclipseDate YYYY-MM-DD
 * @param {string} [midIso] mid-totality ISO timestamp for hour selection
 * @returns {Promise<{available:boolean, reason?:string, time?:string, cloud?:number, low?:number, mid?:number, high?:number, visibilityKm?:number|null}>}
 */
export async function fetchLiveWeather(lat, lon, eclipseDate, midIso) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !eclipseDate) {
        return { available: false, reason: 'bad-args' };
    }
    if (!forecastHorizonOk(eclipseDate)) {
        return {
            available: false,
            reason: 'horizon',
            daysUntil: daysUntil(eclipseDate),
            horizonDays: FORECAST_HORIZON_DAYS
        };
    }

    const key = cacheKey(lat, lon, eclipseDate);
    if (cache.has(key)) {
        return cache.get(key);
    }

    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lon.toFixed(4));
    url.searchParams.set(
        'hourly',
        'cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,visibility'
    );
    url.searchParams.set('start_date', eclipseDate);
    url.searchParams.set('end_date', eclipseDate);
    url.searchParams.set('timezone', 'UTC');

    const pending = (async () => {
        const res = await fetch(url.toString());
        if (!res.ok) {
            throw new Error(`Open-Meteo HTTP ${res.status}`);
        }
        const data = await res.json();
        const times = data.hourly?.time || [];
        if (!times.length) {
            return { available: false, reason: 'no-data' };
        }
        const defaultMid = `${eclipseDate}T18:00:00Z`;
        const idx = pickHourIndex(times, midIso || defaultMid);
        if (idx < 0) {
            return { available: false, reason: 'no-hour' };
        }
        const visibilityM = data.hourly.visibility?.[idx];
        return {
            available: true,
            time: times[idx],
            cloud: data.hourly.cloud_cover?.[idx],
            low: data.hourly.cloud_cover_low?.[idx],
            mid: data.hourly.cloud_cover_mid?.[idx],
            high: data.hourly.cloud_cover_high?.[idx],
            visibilityKm: Number.isFinite(visibilityM) ? Math.round(visibilityM / 1000) : null,
            modelLat: data.latitude,
            modelLon: data.longitude
        };
    })();

    cache.set(key, pending);
    try {
        return await pending;
    } catch (err) {
        cache.delete(key);
        throw err;
    }
}

export function formatWeatherHtml({ climate, live, loading, error }) {
    const parts = [];

    if (Number.isFinite(climate)) {
        parts.push(
            `<span class="${cloudClass(climate)}" title="CM SAF climatology (Aug window, 2002–2020)">${climate}% climate</span>`
        );
    }

    if (loading) {
        parts.push('<span class="weather-loading">forecast…</span>');
    } else if (error) {
        parts.push(`<span class="weather-na" title="${error}">forecast n/a</span>`);
    } else if (live?.available) {
        const c = live.cloud;
        const layers = [];
        if (Number.isFinite(live.low)) layers.push(`L${Math.round(live.low)}`);
        if (Number.isFinite(live.mid)) layers.push(`M${Math.round(live.mid)}`);
        if (Number.isFinite(live.high)) layers.push(`H${Math.round(live.high)}`);
        const layerStr = layers.length ? ` <span class="weather-layers">${layers.join('/')}</span>` : '';
        const vis =
            live.visibilityKm != null
                ? ` · <span class="weather-vis">${live.visibilityKm} km vis</span>`
                : '';
        const hour = live.time ? live.time.slice(11, 16) : '';
        const title = hour ? `Open-Meteo forecast @ ${hour} UTC` : 'Open-Meteo forecast';
        parts.push(
            `<span class="${cloudClass(c)}" title="${title}">${Math.round(c)}% forecast</span>${layerStr}${vis}`
        );
    } else if (live?.reason === 'horizon') {
        const d = live.daysUntil;
        parts.push(
            `<span class="weather-na" title="Open-Meteo free forecast opens ~${live.horizonDays} days before eclipse day">forecast in ${d}d</span>`
        );
    } else if (live && !live.available) {
        parts.push('<span class="weather-na">forecast n/a</span>');
    }

    return parts.length ? parts.join(' · ') : '-';
}

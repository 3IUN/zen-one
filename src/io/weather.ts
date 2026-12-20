// Aktuelles Wetter für die Hintergrund-Animation (Open-Meteo, kostenlos, ohne Key).
// Liefert einen Effekt-Typ statt Rohdaten, damit das Dashboard nur die Animation wählt.

export type WeatherEffect = "clear" | "partly" | "cloudy" | "fog" | "rain" | "snow" | "storm";

export interface WeatherData {
  code: number;
  effect: WeatherEffect;
  label: string;
  isDay: boolean;
  cloudCover: number; // 0–100 %
  precipitation: number; // mm
  windSpeed: number; // km/h
  temperature: number | null; // °C
  updatedAt: number;
}

export function weatherEffect(code: number): WeatherEffect {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 67) return "rain";
  if (code >= 71 && code <= 77) return "snow";
  if (code >= 80 && code <= 82) return "rain";
  if (code >= 85 && code <= 86) return "snow";
  if (code >= 95) return "storm";
  return "cloudy";
}

export function weatherLabel(code: number): string {
  if (code === 0) return "Klar";
  if (code === 1) return "Überwiegend klar";
  if (code === 2) return "Teilweise bewölkt";
  if (code === 3) return "Bedeckt";
  if (code === 45 || code === 48) return "Nebel";
  if (code === 51 || code === 53 || code === 55) return "Nieselregen";
  if (code === 56 || code === 57) return "Gefrierender Niesel";
  if (code === 61) return "Leichter Regen";
  if (code === 63) return "Regen";
  if (code === 65) return "Starker Regen";
  if (code === 66 || code === 67) return "Gefrierender Regen";
  if (code === 71 || code === 73 || code === 75 || code === 77) return "Schnee";
  if (code === 80) return "Leichte Regenschauer";
  if (code === 81 || code === 82) return "Regenschauer";
  if (code === 85 || code === 86) return "Schneeschauer";
  if (code === 95) return "Gewitter";
  if (code === 96 || code === 99) return "Gewitter mit Hagel";
  return "Bewölkt";
}

export function parseWeather(j: any, now: number = Date.now()): WeatherData {
  const cur = j?.current ?? j ?? {};
  const code = Number(cur.weather_code);
  if (!Number.isFinite(code)) throw new Error("weather_code fehlt");
  return {
    code,
    effect: weatherEffect(code),
    label: weatherLabel(code),
    isDay: Number(cur.is_day) === 1,
    cloudCover: Math.max(0, Math.min(100, Number(cur.cloud_cover) || 0)),
    precipitation: Number(cur.precipitation) || 0,
    windSpeed: Number(cur.wind_speed_10m) || 0,
    temperature: Number.isFinite(Number(cur.temperature_2m)) ? Number(cur.temperature_2m) : null,
    updatedAt: now,
  };
}

export async function fetchWeather(
  lat: number,
  lon: number,
  now: number = Date.now(),
  timeoutMs = 8000,
): Promise<WeatherData> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,weather_code,cloud_cover,precipitation,is_day,wind_speed_10m&timezone=auto`;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const j = await res.json();
  return parseWeather(j, now);
}

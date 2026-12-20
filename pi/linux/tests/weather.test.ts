import assert from "node:assert/strict";
import test from "node:test";
import { parseWeather, weatherEffect, weatherLabel } from "../src/io/weather.ts";

test("Wetter: WMO-Codes werden den Animationseffekten zugeordnet", () => {
  assert.equal(weatherEffect(0), "clear");
  assert.equal(weatherEffect(1), "partly");
  assert.equal(weatherEffect(2), "partly");
  assert.equal(weatherEffect(3), "cloudy");
  assert.equal(weatherEffect(45), "fog");
  assert.equal(weatherEffect(48), "fog");
  assert.equal(weatherEffect(61), "rain");
  assert.equal(weatherEffect(80), "rain");
  assert.equal(weatherEffect(71), "snow");
  assert.equal(weatherEffect(86), "snow");
  assert.equal(weatherEffect(95), "storm");
  assert.equal(weatherEffect(99), "storm");
  assert.equal(weatherLabel(2), "Teilweise bewölkt");
  assert.equal(weatherLabel(95), "Gewitter");
});

test("Wetter: Open-Meteo-Antwort parsen", () => {
  const w = parseWeather({
    current: { weather_code: 61, cloud_cover: 88, precipitation: 1.2, is_day: 1, wind_speed_10m: 12, temperature_2m: 7.5 },
  });
  assert.equal(w.code, 61);
  assert.equal(w.effect, "rain");
  assert.equal(w.label, "Leichter Regen");
  assert.equal(w.isDay, true);
  assert.equal(w.cloudCover, 88);
  assert.equal(w.precipitation, 1.2);
  assert.equal(w.temperature, 7.5);
  assert.throws(() => parseWeather({ current: {} }), /weather_code/);
});

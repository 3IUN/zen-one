/* Zendure One — Energiefluss (2D, „Original-Optik“)
 *
 * Eigene Web-Component <zo-flow> für das Dashboard (2D-Energiefluss).
 * Aufbau, Farben, Kacheln, Ring, Flusslinien und Fußzeile sind eigene Umsetzung.
 * Kein hass-Objekt, keine ha-*-Elemente: alle Werte kommen aus unserem
 * /api/state-Snapshot; Klick auf eine Kachel öffnet unser Detail-Fenster.
 *
 *   const el = document.querySelector('zo-flow');
 *   el.setState(snapshot);
 */


// Mondfoto: NASA, Apollo 11 (AS11-44-6667), gemeinfrei; auf 160 px beschnitten (Mondscheibe), als Data-URI eingebettet.
const MOON_IMG = 'data:image/jpeg;base64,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';

// Sternkatalog (hellste Sterne): RA [h], Dec [°], Helligkeit [mag]. Positionen werden aus Standort + Uhrzeit berechnet.
const STARS = [
6.752,-16.716,-1.46, 6.399,-52.696,-.74, 14.261,19.182,-.05, 18.616,38.784,.03, 5.278,45.998,.08, 5.242,-8.202,.13,
7.655,5.225,.34, 5.919,7.407,.5, 1.629,-57.237,.46, 19.846,8.868,.76, 4.599,16.509,.85, 16.49,-26.432,1.06,
13.42,-11.161,.97, 7.755,28.026,1.14, 22.961,-29.622,1.16, 20.69,45.28,1.25, 10.139,11.967,1.35, 7.577,31.888,1.58,
5.419,6.35,1.64, 5.438,28.608,1.65, 5.603,-1.202,1.69, 5.679,-1.943,1.77, 5.533,-.299,2.23, 5.796,-9.67,2.06,
5.585,9.934,3.3, 2.53,89.264,1.98, 11.062,61.751,1.79, 11.031,56.382,2.37, 11.897,53.695,2.44, 12.257,57.033,3.31,
12.9,55.96,1.77, 13.399,54.925,2.27, 13.792,49.313,1.86, .675,56.537,2.24, .153,59.15,2.27, .945,60.717,2.47,
1.43,60.235,2.68, 1.907,63.67,3.37, 3.405,49.861,1.79, 3.136,40.956,2.1, 2.119,23.462,2.0, .14,29.091,2.06,
1.163,35.621,2.05, 2.065,42.33,2.17, 23.079,15.205,2.49, 23.063,28.083,2.42, .22,15.184,2.83, 11.818,14.572,2.14,
10.333,19.842,2.28, 9.46,-8.659,1.98, 14.845,74.156,2.08, 17.582,12.56,2.08, 17.56,-37.104,1.62, 18.403,-34.385,1.85,
18.921,-26.297,2.05, 20.37,40.257,2.23, 19.512,27.96,3.1, 20.77,33.97,2.48, 15.578,26.715,2.23, 3.038,4.09,2.5,
.727,-17.987,2.04, 14.064,-60.373,.61, 12.443,-63.099,.76, 12.795,-59.689,1.25, 14.66,-60.835,-.01, 14.848,-16.042,2.75,
16.005,-22.622,2.3, 17.943,51.489,2.23, 17.507,52.301,2.79, 7.14,-26.393,1.83, 6.977,-28.972,1.5, 6.629,16.399,1.9,
5.992,44.947,1.9, 6.378,-17.956,1.98, 5.627,21.14,3.0, 3.791,24.105,2.87, 3.748,24.113,3.7, 3.763,24.368,3.9, 3.819,24.053,4.2,
];

/** Zeichnet den Sternenhimmel für Standort + Zeit (statisch, einmalig pro Aufruf; Panorama Richtung Süden: Osten links, Westen rechts). */
function drawStarfield(cStatic, cTwink, lat, lon, when, low) {
  const dpr = low ? 1 : Math.min(2, (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1);
  const cw = cStatic.clientWidth, ch = cStatic.clientHeight;
  if (!cw || !ch) return false;
  const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
  const rad = Math.PI / 180;
  const d = when / 86400000 + 2440587.5 - 2451545.0;
  const lst = (((280.46061837 + 360.98564736629 * d + lon) % 360) + 360) % 360;
  const sinLat = Math.sin(lat * rad), cosLat = Math.cos(lat * rad);
  const ctxs = [cStatic, cTwink].map((c) => {
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    return g;
  });
  const place = (raH, dec, mag, idx) => {
    const ha = (lst - raH * 15) * rad, dc = dec * rad;
    const sinAlt = Math.sin(dc) * sinLat + Math.cos(dc) * cosLat * Math.cos(ha);
    const alt = Math.asin(sinAlt) / rad;
    if (alt < 2) return;
    let az = Math.atan2(Math.sin(ha), Math.cos(ha) * sinLat - Math.tan(dc) * cosLat) / rad; // ab Süd, nach Westen
    const x = (0.5 + az / 360) * W;
    const y = (1 - alt / 90) * 0.9 * H;
    const hor = Math.min(1, alt / 12); // nahe am Horizont schwächer
    const r = Math.max(0.7, 2.0 - 0.4 * mag) * dpr * 0.85;
    const a = Math.max(0.4, Math.min(1, 1.25 - 0.17 * mag)) * hor;
    const g = ctxs[idx % 3 === 0 ? 1 : 0];
    g.globalAlpha = a;
    g.fillStyle = mag < 1.3 ? '#fff6e4' : (mag < 2.4 ? '#eef2ff' : '#dfe7ff');
    if (mag < 1.6 && !low) { g.shadowColor = 'rgba(200,220,255,.9)'; g.shadowBlur = 5 * dpr; } else g.shadowBlur = 0;
    g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fill();
  };
  for (let i = 0, n = 0; i < STARS.length; i += 3, n++) place(STARS[i], STARS[i + 1], STARS[i + 2], n);
  // schwache Hintergrundsterne (feste Zufallsverteilung auf der Himmelskugel)
  let seed = 20261227;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let n = 0; n < (low ? 170 : 650); n++) {
    const ra = rnd() * 24, dec = Math.asin(rnd() * 2 - 1) / rad, mag = 3.3 + rnd() * 1.6;
    place(ra, dec, mag, n + 1);
  }
  ctxs.forEach((g) => { g.globalAlpha = 1; g.shadowBlur = 0; });
  return true;
}

// Sonnentextur: NASA/SDO HMI-Intensitaetsbild (gemeinfrei), als Abdunkelungs-Maske (schwarz mit Alpha: Randabdunklung, Sonnenflecken) auf 144 px, Data-URI.
// Die Farbe der Sonne (gelb-weiss am Mittag, orange/rot morgens und abends) kommt weiter aus dem Farbverlauf darunter.
const SUN_IMG = 'data:image/webp;base64,UklGRsgXAABXRUJQVlA4WAoAAAAQAAAAjwAAjwAAQUxQSFMXAAABCYeNJEWOBma/MeQfMAu+ECL6PwF4ZnvsvTcAd+/mnD/tcPeIm0kyM4uIo6rsMSI5/jDlGFVq0JhyqCS92BhqzYAv4ikaN7OqlXlEWN+kon2Je1fp5CVm+5W7OwCstS50B4DVmcNA2jatf9nf90uIiAng3dhYLtbBI+C5oSBA42SmyAFnRVLwVAIXZsf0AdjoldWqs/2vJDnOOeecc845Z5Rzztk3mnPOOeecDarj6Rot/ZCR/2rWKmZq5FYxw2WlZnsJh64+5EU/DVudS1jWarSGNqthO1ewR81GP7Tw07JVXYADHbZ0WWmYodnRwvkzX0KrmC+hVGypUWnYXsKfjg5aumxUzNSs1FdRGjiKmIAJ4BNt27Zt/xP/uu8nX/8YWA2c/U8FHyoYXPz71cDeRxJx8W+ZTcHaIyMdEhhU/PvDBRMXDDLokPD0twosRUBETMBl4qTk1d3MTdzI9V3XtVzDlV3B5V0OfuUXfuYnvu+7vuUbvurLvugH9kRbd3IHt3NLB6/KY+dHfuyngoIui17XV9S7mvYv/Vz+PZ/1SR/3Ud09yb3d092tTvybhp0qWZJJEl1Od0THlRTta7ue8ENf8gHv8x57hPrBHuCurolfMRynlMqkKgiVCMBJMNLrgrEXW1dxHTcUph/ydm/R7C55hHNG/cP9VI2rUIZkAYFGUSQIEESswQEHBYvBwQt7w9e5pIltPd6jbIdTp3mVl7NkyWCABIluRCNFpwjGWLeKSd0rRr3zX+KptprTTT3Fg7TXvm2W92epSoYgSTRJEBxGgAAdBAine4yxNyiOfcbXrf7+ufY2n1t4lofovNWplmb//Pcuvzvu7osz/i0fTWEsur7vb5LNujewuu/wsKkc+c1D7fzlcGs2Trq8js+Oy792+5Eg0i+nelfcXVBlhv6h7fYp4+Zx9pMce5ujsZ8HSXJ3X3Ddce/LkExssFCsjoKSJQizjUP+2yZx5kvN/nuAs0qBMnxxZ/214rwza4CkoCh/DolmkpyzfYemX9AERq90c6d9is1KS6IFsz6IOrrqgCIlHNhyGYQFSoRoRufB3oetuIc7+9TTunmeIJoh0I4rvrw4iPBTSRAUUiIhRHMXGUAUODi5lxX2Kue82wmMQyCCScbAPis/SIBLaBAt0RtmtTIQcANEwqOrdxcr6bb+enwtH+cCLQiSSaIvOwg7Atp5CMiCf/zlgZaeMKfoBBFbJc/9/4q5dDCbjb+vq68vvri77qq77PKCPg6gWwR8YRRkdAYYff/6L3mVJpeukNV65tXsvu6K644+7qu6iCs5P4mv8bXPg2MmIRhwwHecfX+rPPV9dUUcR5UnC9d33fHdx1XXQUdccBl9nBBwUXjhxc3W4dU4KiyFKvB49uqJQkqVCTo7/0YdHN3fu4gFRx3Jj0gOqYWlnF1iQJRJZVVhUGesF2Ep0RSufT+u84urr+P47ECpiE6oVqIVyEFBYQUUpBCCUPcy5SRkJsqKo7jjbxx2ANHre3zA5RV3+CHFlSSfRlJwyxtqRBUAz5AJwQAYqb/9mYvdxV/iSz56d3YGOb/esfgE7oVhgwJOsC7AIJogWWbyYLUg0EyA4+rjOLriswDDv+nFQQcWEHCc3PhjiYwjEnMGEZbyjKQymBkcwFd399XVdz87+w7yMIKUuwoqLBE6+okHXGYhIfyrJKSUjbGhhvjj6ysqiiPjfBx0fUd3dp51P+iI8yyrBFiASvOEYE56GmdiWjmjS9BY3N3wjivI7/rs+wr5Y0XUQfXpV5l83PqJcEgYnUsUmYYZOJwioYbjOO7u4rs7j/CDDzh+v1Y7guOE6qBOzvrurO9mGFnGz3lIIrw8umz/r7yuKRekXiF1eXBdxXXlfHAWHEFf0U64Om51IZRW7jPUBsCdLFh+3nK9WV3TXYShwzIOONLgOzy5v0deRKAkXcSxpPYB7cBPzwDmRQxQ8FaMs4uW54UuKCKABr8w6G9YHwd/wWQVBWBBcEdhGNedxR3UIo0Reu2WAMKdscbmspx1luoIkKKSwNXFHyX+HgTeOILoHFejsBA6Ak0IBBx5bUgIKIjR69kpy7C53Qvfh8EX3FEecRcclNj4S6cCR3VZwfqLUgoB9RXVx+UPDpJIxTO1jm8uWXkro1QdZViO+7wGUnh1Mk6AsEMxCRgn9ZXoecElp3B0Xx4hCkmyko1urVyqSRGqcH3fRd3F4qy7iO4Qri5Dot3fdhWCGCHdnQZR+cFJeetb9rBh62nJ6skSnThUWLKclVpSlIAQ1HcIB911pLVa0McF3XV1CX6vkvAC448HuKkSUpgcObE0q70qCVQYwiVI+OFRPQYgJBckZBpFOwQhSQOOUrqIO+22GDltsKDB6pLs9GpLpu8OojvH/OoAIkLguJsEgdR3AAFcHH1QdH9/fN7dZfDdAEE05Y9S8N7OEowv3A0m02NwbVx3FHD0xU0DgkuAEF0VQL3rLji6Qy7U4DtAIjBWiMgjJRttjxc3rT2IsPOyi+MITQQCqqUOdji6xAoMOkA8Bb8ijSDsqEKcMhxPQlAIjNPF/ef/wt1JFNhZykXn12RhFd5d2tfkY4ohI666QAqxU7w44N4JBVdWXAnXf/nPi9o7/1KTinSjiuOgqGgjQlrFd33wJRd/jyOkF7c7iQpI4XUFgX8vCCmV7nvuXcyZ/89gyU/rQNEo0h7QBwbhyW0ru4oNMkGl2Ky+8wfR3367wy9XIYFUgf/lf4vY2uZfUsCozVIFhZJU4op0PDnYwtKaIN/dDb2+g5CLQPRrfsjVTFsIIH93Y1sLO39XmuAfT7H7EsBbgh9sPHN1xBVw44ArjmdYwfzw0q9RXKBfAMvWGUHwwcb5C1vNM34+0livPbCvGGRq160rEqHuJrtvtDtuA895OC8Y/OCAA6MOECt4OuPeBd3D6Ng/6weExKAzoJzjw6/AATykTo2fF+v3bnt3fHdy6gXZgbs+y/pAtE5+9kzuzfb9eiEn1/7ddAhK36eIiMR5wC2MD1oFBvOEfV+JvM/al1FtNvBYO2F4h3HABquvhf3JyQuoN8ZVAg65o8Br/MVPEYLRQZqBQwYNOAA6RKN8vcA54KMKdVbI3yOID/njxcHtk+b792g2Pv4mgdNJXEEsiBEKwy44d4fR8RyA2q3GmHOZHFkGcnJXRyZ2zrAPf+KH3oA2z7mYVtuKgYVDAZGjz1OFQlFQNEdAx7+1Zx8Ypsl9KJ04tEs+DAissVM8aAfm2Z2q5PlXJ/ir66hoIhwN8HV0+eV37Qqg+Hf02OC9Ds62gXT3PuF2pxURskyIVvWfuf51MJr+9d4ontCd9LH4ebIj+iZQ1DQIf+PfPbhbJZm/XJAKCx1/DKSF+wKs62quvVslDFBNijmOIIJOx4XHgJwPmFD+e/hZFEYhlOH+SpUJ7IqbCQi0dvPz5tgty9L/tyls5Fj3UYDgrwO1uyrJjnGNf0u3RVB6TZZ7rO0iQQp3ApFjiEe2uhc1bLWrAO4hG4ypv/y0QLsjDv3uWzjqBP23WLR6RAWUXdCiE804a1uA6PBe2t9wxsFglIIJCsq7BFQEVBilOjW7DRIgLLX8zMF2QClAyGWXaHJCX5dZnk9+13CkPUsSIAYz6tuRQiX5F+xuCpzg8xAyed7XZybKT0XWQRd1hHYGVJPjDSMFOQxURQO1TeiQg+FA+wIPf4UAs6A4ZU06E1ISE6WRIUKW+6hhUlaAzCw5wTvg8HSAvdjfWMg94Sr+iVa/fghmCuz6A5yYElwlC6lsA2gPqqBKBgABrsrggxAYFwmb5OnHP9359+iDRAYmx0gPCnYAl0khtdvAdi8pyIyGUsFmTlBE3EUwxnd7q/VPiHAbwjo4QAHVhLscHifRVGwDG71kSJUJ9OqPt/d3QpvLArQAYyT72D+l/XKk5D4EeFlxggHbocoUysku0C5C0N30oGA8dtaRv3PqwQf1A1x1JOgO/CfTOQuL6aMLMgaU0LcDCCj1toCekoWdJLL/63/93/9vLQ0S7SgVvFGJQrbjgQIytkvxYUEQP+vj+r7/Copg0IngefbX7JwApQ6GdTG3ADBLQrB3m3cHuBud0Ps1FRCEvvsHqCGPBfrslBqlvIWeHh/Er0TRmCnkhVSqMSSGiGGuFCC+7xdEwYxcJ5KA5EkXEqORN4+DqExBThyilo4A8csV7ZoE3C/wZGAAJ2UhcOtOQdZUQkBcAJmt4k998kcdoGKbgVTWL4gSA+hVXgk5bZbxTgnnd9NIJzJeRoftTyI2gIi0H1w3QBPgPHNlEHgArgA0VtsSRmXNsXPwOnkDQUNdMyykCiDJKGWLZwFxpwQDcV4i92ZC5gfIeor0fgQnXILACOSHDgU+rgwUFB8OWaihaCn3qwAIZmrCq3n3ym6PzELnIVYhIFyHwMW9y4cxXFcC0iX4O71DCFlPuhG0Q+EUhoUME4ccHHxBF1VydSicBw54LXNIpjfFzBHG+PX5UgEztofUhOCC++AYZOTuEAR+G9jRkiESsHucMwKeqeHg5OcWwPtuJ0FKgGH2gr8CL3bHlynRcfO4//zn9Wgk9CimcmTbPWNSr4/AEEkJTf6s0r/A36echO7bpSK7fN7/NB27ROF9k5CuDAnQ/f7QCPSE4boGtCcyk/kX/kXAhvD4mIG4sBvlpDPAC8u8JghmA2QhELI3e/7YpVMdoFrA/gX+m6LDC/J3KMACkoCDbuohwGXIsAS/On1eegirtZlSguxp+/1nkMMhClM0PYDL6YhriNWx/woIjcyE/NzxhPPVZC+2J3CSyn2cnISNgX5OdxHCmt8hag6lLSBQ8r873o1qyO4j3tfk99O5sCYhaFyDKHPvCuiMa1qABOC2acjjA58Psc+SLz8WQc9SCUz9FC5zJBRfBd33HVxgvwI2x4TXzjExFHXhxQQYPBRv/8d6x0CB2UFPAU0VJ8r39eeTCAGKnRyYzWpGdxi0GRGPDb2ZoO7e0f+4CiAxP5dt79GAhggIGUFoaEUBoG8CQLcV4f5hin/uHY6x40d33PX+/gUUYwMjMinY4/2CkuAT3g5Eubu6i7Sa6w3DSKfVXYsqvB4mGFvPU6ZiECAA4rIJCjjvDk/eIkScfF+fYFI0p4YNm53aSdQPGDB8QsypJZEjDhTgBKBlAwS9eOrzjyHChYuCIhHg07KhPBIr0xUqQ8GZf2TnmIe3TuSn/FNtziciKFNcSmwCBfd9Dvfz5gjboyTjpzW5pJFzhW7AYPlo2QL8p6D7UgdgoojiuiMIig5E/BrMuXthZXZ4R4FOYtLZxoefQ5LDdU7jn6TDxyW3QxWee5gGTQQ4gHFtrnqjhLrOAA5wB5OhiDHQj1+/xFsM9D9YofyUgUyOgV0wrysyEJvlXNONugySFGnLWL8I6MQhh4MYDjLWv7f9afjY08d0SjzRKXICd1gZW2v9uXDoUEAfIbIEUTxQBR3Ab5IeGh6mnINzkPMFCCkSITI398ZgppdtFeAq9mPeelQKqOBYOCb3xhJBgVCzR391x0PgDYsW/DmmEDYUsPxjnX1ywh1Z0d2cb7oVlXTFJJWamfht8kMeiUeDeB9PCQAX9ecxB9vv29DXhvqwbYJSYhd5IJ9PuxuhCx8BbPLw6RtWCwUPQWPDCY1e6Hjrh4MJ7Hf/QJZoEwg3uWYdL6JIFMUpWCBHdgikNDtMsaJ7pyhCcb+Rx+79nuPEV8XPYra981PWKNzIMTSevpHbJv2xXh8upDNpJxdBySMcrS0fuJMEu1+/TVkGn2+3MJGfPt5E5zL2ftMmA3Pz53dXpZxWa78tBMXob6UCxN2SlJEC0sM8Xzc4nUbSBsacygADNudjoM+2PZQByB4Qd8jRp8/Bgju95QwUYL7dFIEtGsdA6x62eB8LHYC/DIjfz6dMsHDGPn8fY/y+dHNszG0C5P7xwkLx/14QJCMTeP6K5xmgYTX1e/z2geutv+P7Dbq98asiP4biQgkYOh1C3vUT8P7fP2CR49+/FyJdw+F7BrBPgWWAT2hqbjjp6UJeKojCY/SLDv4x0MnoLdnMmY6wv/+pu5jyH/8zBk7ZCcN+nIjmLpdAPIqFUxNpDN4IGxOdyXPi9MFm6FPh401iXP/nw6L7nkiQcKhJoCL2PrFzCRx7zTBf580z3rkhayC/P3j0ADb0AU/mFlIiBSLE/uJy3wBI3mkWQDGSFHGqi62bOecpMXXfw2I4dAyZE9ymbs/pr+BgEoAGbDBfHKYEHKwjJWsaCoGBDGI4hZNj+7YcZ/uhYuPnFJlCv5BzqvDeMlWMIIdYwqQBQJxQ3coOtCBZCdd2vPjUoeB0wAI3Rk9A/wEqv44nZz4YPHHmE2gKbaWlwA4KkrRDM2mtJCREYCaBKGqKGLInCM+mm6JvgDyYj3D8spFTf18ka+1gaVPLCDjg9qm0G6lIJqx4uxyVJTu8ZwMRURGEKfomTOemG9tACY5gUWGJp2mL4G5eDayJSD3XeIx5nyy2FMfwgTkTd04VEUEcY0/1H6KbTxwhOEnTpcJ6IIByzIgw0+0TPK9ki+3xBIQHu4dKjKcxfcjGdAt1YKq4J3tO97SOpV89A4JkgDhEDaHwVoag8AJY/oQ1mCRPBJWnvy6SjTxNkEaEmYJCtbuN5fzHubIguCgcePxhN2n0m5IEUFMGTwYe8ovC3MMpDyjtFiCxCgiAWegdwvJewACJwhfRncQpp/kAX6gPReYSkMZeTnauOYNcir/20MOAgggizXexzBuTICMMUOOo/NlrIAtUgfYb0kty3UMbzDffKb4I6mgvgQTNXDKFyb7lwqgnwAyXmMoYtHjhAmHSFFGdPPvtwTN9NnIiTPEX6AEz/A6lIKTJCMvfbgUBSIqonSJ4k1RR/PkYyBLEJv7x9cvGcL9uDDrlK1sWKKG1hSxOCpoQIL2E962pp2Mfvmi5Y0oi/hndyz1a8t5XEDZpM8+DJwDFANlsuWAQ8HTtEFNc9GBuAc/iBYgT2Ruw9LX3BuBAVDKGeCIEbyGjm8dy6AlMluhCUEHnFNdwbuID4f7hz01+0bUmPOcirHQoelZ4e0gAmYDqK01d6oaK7vThH0l8m7jtNglnbNE5jc3D3COya3+vVIfAApuMYbOX6G7Xtl5qintsm9PxC4z5UFmRwQYBRJa7T6e1BkzRW6AMdITy1t6Ysrm38233FB9T5xk/fptyBy8Tsv193wReGZojnig6EXs59aXD7Z6/OccDN6cBOh05p0y+vwFZv3+9hUNsoMxUBjPcxIHupg4kn47cT8be25zp8I/s778eVuB/+2f2hjHVBHX0LJ3eZDwZTPx1T8WHe/Dr755oOgB5L/cv/43/OP+Pf34mKkMezuTJHKypPhV98Jo4f2UPfyfzd7L3UB9P5v75f+E/1k43RAkEIHthILHSp8g44AZygoItt+T1ve1IACJA4hPWsHK/o9MtZJJLtgR553KoTXZw42AAO9815TXkfs/8BpyAOToXrWNFb7ZHAaDwUwlPW7C2kCQ/2b1QIJfK8H1+IlAUGS8+gZWeb/UGBihQaxmD7fVwJ4TnDtagiaCL34anIprX0z9tYuWHOBjUQoKSLIdzyHaB7QzmuVMGOuF5OT6f4OmfR9EcO4PeSIh/EPbYDyZJgGA0EJmpjomIFHng4iGa5rjgfyn0eOHAPcxHrH5kgA8Mt6Y6Vr52+v4hmmma/cP/+ugm/huTPU4SEEIRXvIS53756+D///+GaLZln7EXQUQiOtwgCTIEu5EIgiAcTkUBHpyeTj8wRDOuhlI9cQLucMkkwADLxOxFiyQJJzwIHrtH17po1rZZyloD0hHNoECBDpbF695EOOigYEXsbB4YCk29v1OVwdsOExCAIAUwWghBh5NA7K7vdLpo/uqcPs7H1p4EBRkPvMZPRcJdMY47nbVyjD1mf+e8fbtbg0mvqL3PmAdzTFUaj/udaY49cWurPfhP/+n9/sNJx/ev37/ks36nwklJAFZQOCBOAAAAcAcAnQEqkACQAD5hMJZIpCMiISBoAIAMCWlu4XVAADuh1VJsmIdVSbJiHVUmyYh1VJsmIdVSbJiHVUmyYh1VJsmIMAAA/v+5ygAAAAAA';

// Wolken-Textur: einmal in ein Canvas gemalt (weich per shadowBlur). Die Wolken selbst werden in EIN Canvas pro Schicht
// gezeichnet (kein CSS-Filter, keine vielen animierten Ebenen) -> keine abgeschnittenen Kanten/Kachel-Linien beim Scrollen.
let _cloudTex = null;
function cloudTexture() {
  if (_cloudTex) return _cloudTex;
  const cv = document.createElement('canvas');
  cv.width = 540; cv.height = 300;
  const g = cv.getContext('2d');
  if (!g) return null;
  const el = [[95, 88, 72, 38, 'rgba(140,162,200,.6)'], [200, 64, 92, 46, 'rgba(175,192,222,.75)'], [305, 90, 78, 38, 'rgba(150,172,208,.62)'], [205, 96, 120, 30, 'rgba(165,184,216,.5)']];
  g.shadowBlur = 30; g.shadowOffsetX = 3000;
  for (const [x, y, rx, ry, col] of el) {
    g.fillStyle = col; g.shadowColor = col;
    g.beginPath(); g.ellipse(x + 70 - 3000, y + 70, rx, ry, 0, 0, Math.PI * 2); g.fill();
  }
  _cloudTex = cv;
  return cv;
}

const FLOW_CSS = `
:host{display:block;font-size:17.5px;--ov:255,255,255;--bg0:#070b14;--bg1:#121b30;--bg2:#172440;--panel:#0c1322;--txt:#e8eefc;--mut:139,151,179;--stroke:rgba(255,255,255,.08);--glass:rgba(255,255,255,.035);--pv:255,197,61;--imp:255,92,122;--exp:52,211,153;--bat:96,165,250;--load:167,139,250;--np:167,139,250;--chg:56,189,248;--dis:96,165,250;--home:34,211,238;color:var(--txt);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
*{box-sizing:border-box}
.wrap{padding:22px;position:relative;border-radius:24px;background:radial-gradient(120% 80% at 50% 0%,var(--bg1) 0%,var(--bg0) 65%);border:1px solid rgba(var(--ov),.06);overflow:hidden}
.wrap:before{content:'';position:absolute;inset:0;pointer-events:none;background:radial-gradient(40% 30% at 18% 18%,rgba(var(--pv),.11),transparent 70%),radial-gradient(40% 35% at 85% 40%,rgba(var(--bat),.09),transparent 70%),radial-gradient(35% 30% at 50% 45%,rgba(var(--home),.10),transparent 70%)}
header{display:flex;align-items:center;flex-wrap:wrap;margin:0 0 20px;position:relative;z-index:2}
header>*{margin:3px 0 3px 8px}
.title{font-size:1.05em;font-weight:650;display:flex;align-items:center;margin:3px auto 3px 0;letter-spacing:.01em}
.live{--lv:var(--exp);width:8px;height:8px;border-radius:50%;background:rgb(var(--lv));margin-right:10px;position:relative}
.live:after{content:'';position:absolute;inset:0;border-radius:50%;background:rgb(var(--lv));opacity:0;animation:ping 2s infinite}
@keyframes ping{0%{transform:scale(1);opacity:.7}100%{transform:scale(3.5);opacity:0}}
.clock{font-variant-numeric:tabular-nums;color:var(--txt);font-weight:650;margin-left:4px;font-size:1.45em;letter-spacing:.01em}
.pill{font-size:.74em;color:rgb(var(--mut));padding:6px 11px;border-radius:999px;background:var(--glass);border:1px solid var(--stroke)}
.pill b{color:var(--txt);font-weight:650;font-variant-numeric:tabular-nums;margin-left:4px}
.pill.pd:before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:7px;vertical-align:middle;position:relative;top:-1px;background:rgb(var(--c));box-shadow:0 0 0 1px rgba(var(--c),.35)}
.stage{position:relative;z-index:1}
svg.links{position:absolute;top:0;left:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:0}
.track{fill:none;stroke:rgba(var(--ov),.07);stroke-width:2}
.link{opacity:0;transition:opacity .8s ease}
.link.on{opacity:1}
.flow{fill:none;stroke:rgb(var(--c));stroke-width:4.5;stroke-linecap:round;stroke-dasharray:0 18;opacity:0;transition:opacity .6s;animation:dash var(--d,1s) linear infinite}
.link.on .flow{opacity:1}
.link.on .track{stroke:rgba(var(--c),.28)}
.link.rev .flow{animation-direction:reverse}
@keyframes dash{from{stroke-dashoffset:0}to{stroke-dashoffset:-18}}
.layout{position:relative;z-index:1;display:grid;grid-template-columns:1fr minmax(170px,1.15fr) 1fr;grid-template-areas:"pv hub bat" "grid hub bat";grid-gap:24px 34px;align-items:center}
.node{position:relative;padding:15px 16px;border-radius:22px;background:linear-gradient(180deg,rgba(12,19,34,.46) 0%,rgba(12,19,34,.76) 42%,rgba(12,19,34,.94) 100%);border:1px solid var(--stroke);cursor:pointer;transition:border-color .5s,box-shadow .5s,transform .25s,opacity .5s;min-width:0;box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.pv,.bat:first-child{background:linear-gradient(180deg,rgba(12,19,34,.16) 0%,rgba(12,19,34,.36) 42%,rgba(12,19,34,.62) 100%)}
.node:active{transform:scale(.98)}
.node.on{border-color:rgba(var(--c),.6);box-shadow:0 0 22px -8px rgba(var(--c),.45)}
.node:not(.on){border-color:rgba(var(--ov),.05)}
.node:not(.on) .val,.node:not(.on) .n-top{opacity:.7}
.pv{grid-area:pv}.grid{grid-area:grid}.bat{grid-area:bat}
.layout.hl{grid-template-areas:"pv hub bat" "grid hub bat" "lo lo bat"}
.loads{grid-area:lo;align-self:end;position:relative;z-index:1;display:flex;flex-wrap:wrap;gap:12px 12px;margin-top:0;justify-content:center}
.node.load{min-width:0;flex:0 0 214px;display:grid;grid-template-columns:1fr auto;align-items:center;gap:1px 8px;padding:8px 12px;border-radius:16px}
.node.load .n-top{grid-column:1;grid-row:1;margin:0;min-width:0}
.node.load .n-top .lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:.04em}
.node.load .val{grid-column:2;grid-row:1;margin:0;font-size:.62em;line-height:1}
.node.load .tag{grid-column:1;grid-row:2;justify-self:start;margin:0;font-size:.62em;padding:2px 8px}
.node.load .sub{grid-column:1/3;grid-row:3;margin:0;font-size:.66em;line-height:1.25;opacity:.85}
.node.load .tag{color:rgb(var(--load))}
.node.load.run .num{color:rgb(var(--load))}
.node.load.run{border-color:rgba(var(--load),.5);animation:loadpulse 4.5s ease-in-out infinite}
@keyframes loadpulse{0%,100%{box-shadow:0 0 0 0 rgba(var(--load),0),0 0 6px rgba(var(--load),.10)}50%{box-shadow:0 0 0 2px rgba(var(--load),.07),0 0 13px rgba(var(--load),.24)}}
.node.load.k-solar{--load:255,197,61}
.node.load.k-battery{--load:96,165,250}
.node.load.off{opacity:.62}
:host(.cmp) .loads{gap:10px 12px}
:host(.cmp) .layout.hl{grid-template-areas:"hub pv grid" "hub bat bat" "lo lo lo"}
:host(.cmp.cmp-p) .layout.hl{grid-template-areas:"hub hub" "pv grid" "bat bat" "lo lo"}
.bats{grid-area:bat;display:flex;flex-direction:column;justify-content:center;gap:18px;min-width:0}
.bats .bat{grid-area:auto}
.n-top{display:flex;align-items:center;color:rgb(var(--mut));font-size:.7em;text-transform:uppercase;letter-spacing:.1em;font-weight:650}
.ico{width:32px;height:32px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:rgba(var(--c),.16);color:rgb(var(--c));flex:none;margin-right:9px}
.ico svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.lbl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.conn{flex:0 0 auto;margin-left:6px;display:inline-flex;align-items:center;opacity:.7;color:rgb(var(--mut))}
.conn svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.conn.via-cloud{color:rgb(var(--home));opacity:.95}   /* nicht ".cloud": die Wetter-Animation nutzt diese Klasse */
.no-part{flex:0 0 auto;margin-left:5px;color:rgb(var(--np));font-weight:800}
.node.nopart{border-color:rgba(var(--np),.55);box-shadow:0 0 20px -8px rgba(var(--np),.45)}
.node.nopart .tag{color:rgb(var(--np));font-weight:700}
.node.nopart .num{color:rgb(var(--np))}
.val{margin-top:12px;display:flex;align-items:baseline}
.num{font-size:1.95em;font-weight:750;letter-spacing:-.025em;font-variant-numeric:tabular-nums;line-height:1;color:var(--txt);transition:color .5s}
.node.on .num{color:rgb(var(--c))}
.unit{font-size:.85em;color:rgb(var(--mut));font-weight:650;margin-left:5px}
.tag{display:inline-flex;margin-top:9px;font-size:.64em;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:3px 9px;border-radius:999px;background:rgba(var(--c),.15);color:rgb(var(--c))}
.tag:empty{display:none}
.sub{margin-top:9px;font-size:.74em;color:rgb(var(--mut));line-height:1.55}
.sub:empty{display:none}
.sub .sr{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;column-gap:12px}
.sub .sr b{color:var(--txt);font-weight:650;font-variant-numeric:tabular-nums;margin-left:auto}
.soc{margin-top:13px;position:relative;height:12px;border-radius:999px;background:rgba(var(--ov),.12);box-shadow:inset 0 0 0 1px rgba(var(--ov),.08);overflow:hidden}
.soc-fill{position:absolute;top:0;left:0;bottom:0;width:0;border-radius:inherit;background:linear-gradient(90deg,rgba(var(--sc,var(--c)),.65),rgb(var(--sc,var(--c))));box-shadow:0 0 8px rgba(var(--sc,var(--c)),.45);transition:width 1.2s cubic-bezier(.2,.8,.2,1)}
.bat.on:not(.nopart) .soc:after{content:'';position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px rgba(var(--c),.95),inset 0 0 9px 1px rgba(var(--c),.6);pointer-events:none;animation:edge 4.2s ease-in-out infinite}
@keyframes edge{0%,100%{opacity:.1}50%{opacity:1}}
.soc-low,.soc-high{position:absolute;top:0;bottom:0;background:repeating-linear-gradient(-45deg,rgba(var(--ov),.22) 0 3px,rgba(var(--ov),.06) 3px 6px);pointer-events:none}
.soc-low{left:0;border-right:1px solid rgba(var(--ov),.5)}
.soc-high{right:0;border-left:1px solid rgba(var(--ov),.5)}
*{-webkit-tap-highlight-color:transparent}
.core,.hub,.hub-wrap,.node,.temp,.brand,.full-line{-webkit-user-select:none;user-select:none}
.soc,.soc-row{cursor:pointer;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
.soc-row *,.avail *{-webkit-user-select:none;user-select:none}
.node.bat{-webkit-user-select:none;user-select:none}
.volt-band{display:none;position:absolute;top:0;bottom:0;left:0;width:0;min-width:3px;border-radius:inherit;background:linear-gradient(90deg,rgba(var(--sc,var(--c)),.65),rgb(var(--sc,var(--c))))}
.node.volt .soc-fill,.node.volt .soc-low,.node.volt .soc-high{display:none}
.node.volt .volt-band{display:block}
.soc-row{display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:12px;margin-top:7px;font-size:.74em;color:rgb(var(--mut))}
.soc-row b{color:var(--txt);font-weight:650;font-variant-numeric:tabular-nums;margin-left:auto}
.avail{display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:12px;margin-top:6px;font-size:.74em;color:#8fe3a8}
.avail b{color:#8fe3a8;font-weight:700;font-variant-numeric:tabular-nums;margin-left:auto}
.full-line{display:block;margin:2px 0 1px;font-size:.6em;line-height:1.15;color:rgb(var(--mut));cursor:pointer;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}
.pv,.grid{container-type:inline-size}
.node .tag{max-width:100%;box-sizing:border-box;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:min(.64em,8.2cqw);letter-spacing:min(.08em,.45cqw);padding:3px min(9px,3cqw)}
.pv .sub,.grid .sub{font-size:min(.74em,6.6cqw)}
.pv .sub .sr,.grid .sub .sr{flex-wrap:nowrap;white-space:nowrap;column-gap:8px}
.bat{container-type:inline-size}
.bat .lbl{font-size:min(1em,7.5cqw)}
.bat .soc-row,.bat .avail{flex-wrap:nowrap;white-space:nowrap;column-gap:6px;font-size:min(.74em,8cqw)}
.bat .full-line{overflow:hidden;text-overflow:ellipsis;font-size:min(.6em,6.5cqw)}
.full-line.fresh{color:#5ccb76}
.full-line.aging{color:#f2a93b}
.full-line.stale{color:#f0776b}
.hub-wrap{grid-area:hub;display:flex;flex-direction:column;align-items:center}
.hub{position:relative;width:100%;max-width:250px}
:host(.silk) .hub{max-width:320px}
:host(.silk) .layout{grid-template-columns:1fr minmax(220px,1.35fr) 1fr}
.hub:before{content:'';display:block;padding-top:100%}
.hub svg.ring{position:absolute;top:0;left:0;width:100%;height:100%;transform:rotate(-90deg);overflow:visible}
.ring-bg{fill:none;stroke:rgba(var(--ov),.06);stroke-width:6}
.orbit{fill:none;stroke:rgba(var(--ov),.5);stroke-width:1.3;stroke-linecap:round;stroke-dasharray:0 4;transform-origin:60px 60px;animation:spin 40s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.seg{fill:none;stroke:currentColor;stroke-width:6;stroke-linecap:round;stroke-dasharray:0 100;opacity:0;transition:opacity .6s,stroke-dasharray 1.2s cubic-bezier(.2,.8,.2,1),stroke-dashoffset 1.2s cubic-bezier(.2,.8,.2,1)}
.core{position:absolute;top:14%;left:14%;right:14%;bottom:14%;border-radius:50%;background:radial-gradient(circle at 50% 28%,var(--bg2),var(--bg0) 72%);border:1px solid rgba(var(--ov),.08);box-shadow:0 0 0 1px rgba(var(--home),.35),inset 0 1px 0 rgba(var(--ov),.07);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;cursor:pointer}
.core .hico{display:flex;align-items:center;justify-content:center;width:50px;height:50px;border-radius:16px;margin-bottom:6px;color:rgb(var(--home));background:rgba(var(--home),.16)}
.core .hico svg{width:30px;height:30px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.core .val{margin:0}
.core .num{font-size:2.15em;color:rgb(var(--home))}
.hub-lbl{font-size:.62em;letter-spacing:.16em;text-transform:uppercase;color:rgb(var(--mut));font-weight:650;margin-top:7px}
.mix .aut-pill{display:inline-flex;justify-content:center;align-items:center;width:max-content;max-width:100%;margin:0 auto 6px;padding:4px 12px;border:1px solid var(--stroke);border-radius:999px;background:var(--glass);color:rgb(var(--mut));font-size:.95em;letter-spacing:.06em;text-transform:uppercase;font-weight:600}
.mix .aut-pill b{margin-left:6px;color:var(--txt);letter-spacing:.02em}
.brand{position:relative;margin-left:14px;font-size:.95em;font-weight:650;letter-spacing:.01em;color:var(--txt);cursor:pointer;user-select:none;text-shadow:0 0 10px rgba(var(--home),.55),0 0 26px rgba(var(--home),.3)}
.brand:hover{text-shadow:0 0 12px rgba(var(--home),.8),0 0 32px rgba(var(--home),.45)}
.brand .brand-z{position:relative;display:inline-block;font-size:1.34em;line-height:.9;color:#4ade80;text-shadow:0 0 12px rgba(74,222,128,.45),0 0 26px rgba(74,222,128,.2)}
.brand .brand-o{position:relative;display:inline-block;font-size:1.34em;line-height:.9;color:#4ade80;text-shadow:0 0 12px rgba(74,222,128,.45),0 0 26px rgba(74,222,128,.2)}
.brand img.fws{display:none;position:absolute;left:-8%;top:50%;width:116%;height:230%;transform:translateY(-50%);object-fit:fill;pointer-events:none;z-index:-1}
.brand.newyear img.fws{display:block}
.brand svg.hat,.brand svg.ears,.brand svg.egg{display:none;position:absolute;pointer-events:none;filter:drop-shadow(0 1px 3px rgba(0,0,0,.45))}
.brand.xmas svg.hat{display:block;width:24px;height:18px;left:-8px;top:-5px;transform:rotate(-26deg);opacity:.8}
.brand.easter svg.ears{display:block;width:23px;height:26px;left:-3px;top:-24px}
.brand.easter svg.egg{display:block;width:11px;height:14px;right:-13px;bottom:-3px;transform:rotate(16deg)}
.wx-demo{display:none;margin-left:14px;font-size:.62em;letter-spacing:.12em;text-transform:uppercase;font-weight:700;color:rgb(var(--pv));opacity:.9}
.wx-demo.on{display:inline-block}
.temp{margin-left:10px;font-size:.7em;color:rgb(var(--mut));font-weight:600;letter-spacing:.01em;font-variant-numeric:tabular-nums;cursor:pointer}
.wrap.wx-off .sky{display:none}
.wrap.wx-low .sky-stars canvas.tw{animation:none;opacity:1}
.wrap.wx-low .sky-sun::after{display:none}
.wrap.wx-low .sky-sun::before{inset:-30px}
.wrap.wx-low .sky-fog.on{animation:none}
.wrap.wx-low .sky-stars{transition:none}
.temp:empty{display:none}
.mix{display:flex;flex-direction:column;align-items:center;font-size:.7em;color:rgb(var(--mut));margin-top:44px;transform:translateY(56px)}
.mix-row{display:flex;flex-wrap:wrap;justify-content:center}
.mix span{display:flex;align-items:center;margin:0 6px}
.mix i{width:7px;height:7px;border-radius:50%;background:rgb(var(--c));box-shadow:0 0 0 1px rgba(var(--c),.35);margin-right:5px}
.mix b{color:var(--txt);font-variant-numeric:tabular-nums;font-weight:600;margin-left:4px}
footer .footslot{flex:1 0 100%;display:none;justify-content:center}
:host(.cmp) footer .footslot{display:flex}
footer{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;padding-top:18px;border-top:1px solid var(--stroke);position:relative}
.stat{flex:1 1 auto;min-width:max-content;display:flex;flex-direction:column;padding:11px 13px;border-radius:15px;background:linear-gradient(150deg,rgba(var(--c,var(--ov)),.11),rgba(var(--c,var(--ov)),.015) 62%);border:1px solid rgba(var(--c,var(--ov)),.2)}
.stat span{font-size:.62em;color:rgb(var(--mut));text-transform:uppercase;letter-spacing:.09em;font-weight:650;display:flex;align-items:center;margin-bottom:5px}
.stat span i{flex:none;width:6px;height:6px;border-radius:50%;background:rgb(var(--c));margin-right:6px}
.stat b{font-size:1.1em;font-variant-numeric:tabular-nums;font-weight:700;margin-top:auto}
.stat small{color:rgb(var(--mut));font-weight:500;font-size:.65em;margin-left:3px}

:host([fill]){height:100%}
:host([fill]) .wrap{height:100%;padding:0}
:host([fill]) .content{position:absolute;top:0;left:0;width:100%;padding:22px;transform-origin:top left}

.sky-clouds,.sky-fog,.sky-flash,.sky-wx{position:absolute;inset:0;pointer-events:none}
.sky-stars{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity 4s}
.sky-stars canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.sky-stars canvas.tw{animation:twk 6s ease-in-out infinite alternate}
@keyframes twk{from{opacity:.45}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.sky-stars canvas.tw{animation:none}}
.sky-clouds{overflow:hidden;z-index:2}
.sky-clouds .layer{position:absolute;inset:0}
.sky-clouds canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.sky-fog{z-index:3}
.sky-wx{z-index:4}
.sky-flash{z-index:5}
@keyframes cloudmove{from{transform:translateX(-130%)}to{transform:translateX(300%)}}
.sky-fog{opacity:0;transition:opacity 1.8s;background:linear-gradient(180deg,transparent 8%,rgba(195,210,235,.2) 30%,rgba(195,210,235,.08) 52%,rgba(195,210,235,.24) 80%,transparent 100%)}
.sky-fog.on{opacity:1;animation:fogdrift 12s ease-in-out infinite alternate}
@keyframes fogdrift{from{transform:translateY(-8%)}to{transform:translateY(8%)}}
.sky-wx{width:100%;height:100%;opacity:0;transition:opacity 1.2s}
.sky-wx.on{opacity:1}
.sky-flash{background:rgba(205,220,255,.45);opacity:0;transition:opacity .45s}
dialog.det{color:var(--txt);background:linear-gradient(180deg,rgba(12,19,34,.92),rgba(12,19,34,.98)),var(--bg1);border:1px solid rgba(var(--c,var(--ov)),.55);border-radius:22px;padding:0;width:min(520px,92vw);box-shadow:0 0 28px -6px rgba(var(--c,var(--ov)),.55),0 20px 60px rgba(0,0,0,.55)}
:host(.silk) dialog.det{font-size:17.5px}
dialog.det::backdrop{background:rgba(0,0,0,.55);backdrop-filter:blur(2px)}
.det-h{display:flex;justify-content:space-between;align-items:center;padding:14px 16px;border-bottom:1px solid rgba(var(--c,var(--ov)),.3);font-weight:650;color:rgb(var(--c,var(--ov)))}
.det-x{background:none;border:0;color:rgb(var(--mut));font-size:20px;cursor:pointer;line-height:1}
.det-b{padding:12px 16px 16px;font-size:.85em}
.det-row{display:flex;justify-content:space-between;gap:12px;padding:5px 0;border-bottom:1px solid rgba(var(--ov),.06)}
.det-row span{color:rgb(var(--mut))}
.det-row b{font-variant-numeric:tabular-nums}
.dev-b{background:none;border:1px solid rgba(var(--ov),.14);border-radius:999px;color:rgb(var(--mut));font:inherit;font-size:.78em;padding:2px 10px;cursor:pointer;opacity:.8}.dev-b:hover{opacity:1;border-color:rgba(var(--ov),.3)}
.det-sub{margin:12px 0 4px;font-size:.72em;text-transform:uppercase;letter-spacing:.08em;color:rgb(var(--mut));font-weight:650}
.det-warn{margin:8px 0 0;padding:8px 10px;border:1px solid rgb(var(--warn, 227 179 65));border-radius:8px;font-size:.85em;line-height:1.35;color:rgb(var(--fg));background:rgba(227,179,65,.08)}
.ctl{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 8px}
.ctl-b{font:inherit;font-size:.76em;font-weight:650;padding:7px 12px;border-radius:999px;border:1px solid rgba(var(--ov),.16);background:rgba(var(--ov),.04);color:var(--txt);cursor:pointer;display:inline-flex;align-items:center;gap:6px}
.ctl-b:disabled{opacity:.5;cursor:default}
.ctl-b.on{border-color:rgba(52,211,153,.55);background:rgba(52,211,153,.13);color:#7ee787}
.ctl-b.off{border-color:rgba(255,92,122,.45);background:rgba(255,92,122,.12);color:#ff8ba0}
.ctl-b.act{border-color:rgba(56,189,248,.55);background:rgba(56,189,248,.13);color:#7dd3fc}
.ctl-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:4px 0}
.ctl-w{width:88px;font:inherit;font-size:.8em;font-variant-numeric:tabular-nums;padding:7px 9px;border-radius:10px;border:1px solid rgba(var(--ov),.16);background:rgba(0,0,0,.28);color:var(--txt)}
.ctl-hint{font-size:.72em;color:rgb(var(--mut));line-height:1.45;margin:2px 0 6px}
.ctl-msg{font-size:.74em;color:#ff8ba0;margin:4px 0 6px}
.ctl-soc{display:flex;align-items:center;gap:10px;margin:6px 0 2px}
.ctl-soc-l{font-size:.78em;color:rgb(var(--mut));min-width:44px}
.ctl-soc-r{flex:1 1 auto;min-width:0;height:30px;accent-color:rgb(var(--bat))}
.ctl-soc-v{font-size:.84em;font-weight:650;min-width:48px;text-align:right;font-variant-numeric:tabular-nums}
.dchart{width:100%;height:130px;display:block;margin-top:2px}
table.packs{width:100%;border-collapse:collapse;font-size:.78em}
table.packs th{text-align:left;color:rgb(var(--mut));font-weight:600;padding:3px 4px}
table.packs td{padding:3px 4px;border-top:1px solid rgba(var(--ov),.06);font-variant-numeric:tabular-nums}
.sky{position:absolute;inset:0;pointer-events:none;z-index:0;overflow:hidden;border-radius:inherit}
.sky-sun{position:absolute;z-index:1;width:60px;height:60px;border-radius:50%;--s0:255,253,240;--s1:255,236,170;--s2:255,206,106;--s3:255,170,70;--sg:255,190,90;background:radial-gradient(circle at 46% 42%,rgb(var(--s0)) 0%,rgb(var(--s1)) 48%,rgb(var(--s2)) 82%,rgb(var(--s3)) 100%);opacity:0;transition:opacity 1s,left .8s,top .8s}
.sun-tex{position:absolute;inset:0;width:100%;height:100%;border-radius:50%;pointer-events:none;display:block;user-select:none}
.sky-sun::before,.sky-sun::after{content:"";position:absolute;border-radius:50%;pointer-events:none}
.sky-sun::before{inset:-44px;background:radial-gradient(closest-side,rgba(var(--sg),.7) 0%,rgba(var(--sg),.4) 34%,rgba(var(--sg),.14) 62%,rgba(var(--sg),0) 100%)}
.sky-sun::after{inset:-150px;background:radial-gradient(closest-side,rgba(var(--sg),.24) 0%,rgba(var(--sg),.11) 30%,rgba(var(--sg),.035) 60%,rgba(var(--sg),0) 100%)}
.sky-moon{position:absolute;z-index:1;width:54px;height:54px;opacity:0;transition:opacity 1s,left .8s,top .8s}
.sky-moon svg{width:100%;height:100%;overflow:visible}
.sky-moon .moon-bg{fill:rgba(150,165,200,.11)}
@media (max-width:640px){.wrap{padding:14px 12px}.layout{gap:14px 12px;grid-template-columns:1fr minmax(120px,1fr) 1fr}.num{font-size:1.4em}.core .num{font-size:1.5em}.hub-lbl{font-size:.5em;letter-spacing:.08em;margin-top:4px}.core .hico{width:38px;height:38px;border-radius:12px;margin-bottom:4px}.core .hico svg{width:24px;height:24px}}
@supports (container-type: inline-size){.hub{container-type:inline-size}.core .hico{width:min(50px,20cqw);height:min(50px,20cqw);border-radius:min(16px,6.4cqw);margin-bottom:min(6px,2.4cqw)}.core .hico svg{width:min(30px,12cqw);height:min(30px,12cqw)}.core .num{font-size:min(2.15em,14.8cqw)}.core .unit{font-size:min(.85em,6cqw);margin-left:min(5px,2cqw)}.hub-lbl{font-size:min(.62em,5cqw);letter-spacing:min(.16em,.5cqw);margin-top:min(7px,2.8cqw)}}
/* Kompaktansicht (Ring-Ansicht) fuer kleine Bildschirme: 7-Zoll-Tablets quer (ca. 1024x600) und hochkant. Gleiche Kacheln, andere Anordnung, keine Verbindungslinien. */
:host(.cmp) svg.links{display:none}
:host(.cmp) .layout{grid-template-columns:minmax(190px,.8fr) 1fr 1fr;grid-template-areas:"hub pv grid" "hub bat bat";gap:12px 14px;align-items:stretch}
:host(.cmp) .hub-wrap{align-self:center}
:host(.cmp) .hub{max-width:230px}
:host(.cmp) .mix{margin-top:10px;transform:none}
:host(.cmp) .bats{flex-direction:row;gap:12px;align-items:stretch}
:host(.cmp) .bats .bat{flex:1 1 0;min-width:0}
:host(.cmp) .node{padding:10px 12px;border-radius:16px}
:host(.cmp) .node{font-size:1.22em}
:host(.cmp) .node .num{font-size:1.6em}
:host(.cmp) .mix{font-size:.85em}
:host(.cmp) footer .stat{font-size:1.15em}
:host(.cmp) .grid{background:linear-gradient(180deg,rgba(12,19,34,.16) 0%,rgba(12,19,34,.36) 42%,rgba(12,19,34,.62) 100%)}
:host(.cmp) .bats .bat,:host(.cmp) .bats .bat:first-child{background:linear-gradient(180deg,rgba(12,19,34,.58) 0%,rgba(12,19,34,.84) 42%,rgba(12,19,34,.96) 100%)}
:host(.cmp) .wrap{padding:10px 12px}
:host(.cmp) .bats .lbl{letter-spacing:0;font-size:.68em}
:host(.cmp) .core .num{font-size:min(2.7em,19cqw)}
:host(.cmp) .hub-lbl{font-size:min(.8em,6.2cqw)}
:host(.cmp.cmp-p) .layout{grid-template-columns:1fr 1fr;grid-template-areas:"hub hub" "pv grid" "bat bat";gap:12px}
:host(.cmp.cmp-p) .bats{flex-direction:column}
:host(.cmp.cmp-p) .bats .lbl{font-size:.9em;letter-spacing:.06em}
:host(.cmp.cmp-p) .hub{max-width:280px}
:host(.cmp.cmp-p) .core{background:radial-gradient(circle at 50% 28%,rgba(14,22,40,.34),rgba(8,13,26,.46) 72%);-webkit-backdrop-filter:none;backdrop-filter:none}
`;

const ICON_PV = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>';
const ICON_GRID = '<svg viewBox="0 0 24 24"><path d="M8 3l4 5 4-5M9 9h6M8.5 9v12M15.5 9v12M6 21h12M9.5 13h5M9.5 17h5"/></svg>';
// Anbindung eines Geraets: Haus = HTTP lokal, Funk = MQTT (lokaler Broker), Wolke = Zendure-Cloud
const ICON_CONN = {
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7.1 8.6 4.7 4.7 0 0 0 7 18z"/></svg>',
  mqtt: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="1.8"/><path d="M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.4 5.4a9.4 9.4 0 0 0 0 13.2M18.6 5.4a9.4 9.4 0 0 1 0 13.2"/></svg>',
  http: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 4.5l8 7"/><path d="M6.5 10.5V19h11v-8.5"/></svg>',
};
const CONN_TXT = { cloud: 'Zendure-Cloud (MQTT)', mqtt: 'MQTT – lokaler Broker', http: 'HTTP lokal (zenSDK)' };
const ICON_BAT = '<svg viewBox="0 0 24 24"><rect x="3" y="8" width="16" height="9" rx="2"/><path d="M21 11v3"/><path d="M6.5 11v3M9.5 11v3"/></svg>';
const ICON_HOME = '<svg viewBox="0 0 24 24"><path d="M3 11.5L12 4l9 7.5"/><path d="M5.5 10.5V20h13v-9.5"/><path d="M12.8 12.2l-2.6 3.6h2.2l-.6 2.7 2.9-3.9h-2.2z"/></svg>';
const LOAD_ICONS = {
  car: '<svg viewBox="0 0 24 24"><path d="M4 15l1.7-4.6A2 2 0 0 1 7.6 9h8.8a2 2 0 0 1 1.9 1.4L20 15"/><rect x="3" y="15" width="18" height="4" rx="1.6"/><circle cx="7.5" cy="19" r="1.5"/><circle cx="16.5" cy="19" r="1.5"/><path d="M11 3l-1.6 3h3.2L11 9"/></svg>',
  plug: '<svg viewBox="0 0 24 24"><path d="M9 3v4M15 3v4"/><path d="M6.5 7h11v4a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.5V21"/></svg>',
  heat: '<svg viewBox="0 0 24 24"><path d="M12 3c1 3 4 4.5 4 8.5a4 4 0 0 1-8 0c0-1.7.8-2.6 1.6-3.6.6 1 1.2 1.3 1.7 1.6C11.4 7.3 11.2 5 12 3z"/><path d="M6 20h12"/></svg>',
  washer: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="13" r="4.5"/><circle cx="8" cy="6.5" r=".7"/><path d="M10.5 13c.8-1 2.2-1 3 0"/></svg>',
  dryer: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="13" r="4.5"/><circle cx="8" cy="6.5" r=".7"/><path d="M9.5 15.5c1-2 1.5-1 2.5-3s1.5-1 2.5-3"/></svg>',
  dish: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 8h16"/><circle cx="7" cy="5.5" r=".7"/><path d="M8 15h8M9 12.5h6M10 18h4"/></svg>',
  fridge: '<svg viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M6 10h12"/><path d="M9 6v1.5M9 13v3"/></svg>',
  freezer: '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M12 7v10M8.5 9l7 6M15.5 9l-7 6"/></svg>',
  oven: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 8h16"/><rect x="7" y="11" width="10" height="7" rx="1"/><circle cx="7.5" cy="5.5" r=".7"/><circle cx="11" cy="5.5" r=".7"/></svg>',
  cooker: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="9" cy="8" r="2"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="14" r="2"/><circle cx="15" cy="14" r="2"/></svg>',
  boiler: '<svg viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M12 7c1.2 1.6 2 2.5 2 3.8a2 2 0 0 1-4 0C10 9.5 10.8 8.6 12 7z"/><path d="M9.5 17h5"/></svg>',
  pump: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 12l3.5-3.5M12 12l-3.5-3.5M12 12v5"/><circle cx="12" cy="12" r=".9"/></svg>',
  ac: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="7" rx="2"/><path d="M7 15.5c0 1.5-1 2-1 3.5M12 15.5c0 1.5-1 2-1 3.5M17 15.5c0 1.5-1 2-1 3.5"/></svg>',
  bike: '<svg viewBox="0 0 24 24"><circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-7h5l3 7M10 9l2 7h6M9 6.5h3"/></svg>',
  pc: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/></svg>',
  light: '<svg viewBox="0 0 24 24"><path d="M9 17h6M10 20h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 2.5L5.5 13H11l-1 8.5L18.5 10H13z"/></svg>',
  solar: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.6"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/></svg>',
  battery: '<svg viewBox="0 0 24 24"><rect x="3" y="8" width="16" height="9" rx="2"/><path d="M21 11v3"/><path d="M10.5 10.2l-1.6 2.6h2.2l-1 2.4"/></svg>',
};
function multi0(centers, srcX) {
  const x1 = centers[0], x2 = centers[centers.length - 1];
  return centers.length > 1 ? Math.min(x2, Math.max(x1, srcX)) : x1;
}
function flowExclW(st) {
  return ((st && st.loads) || []).reduce((a, l) => a + (l.available && l.includeInHouse === false ? Number(l.powerW) || 0 : 0), 0);
}

function fmtW(v) {
  const n = Math.round(Math.abs(Number(v) || 0));
  if (n >= 10000) return { num: (n / 1000).toFixed(1).replace('.', ','), unit: 'kW' };
  return { num: String(n), unit: 'W' };
}
function fmtKwh(v) {
  if (v === null || v === undefined || !isFinite(Number(v))) return '—';
  return (Math.round(Number(v) * 100) / 100).toFixed(2).replace('.', ',');
}
function fmtPct(v) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  return Math.max(0, Math.min(100, Math.round(v))) + ' %';
}
function fmtClock() {
  return new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}
function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Reiner WR ohne Akku (z. B. Hyper über Cloud-MQTT): kein SOC, keine Kapazität.
// Sein Solar-Eingang läuft über das Gerät ins Haus (Solar→WR→Haus), nicht direkt Solar→Haus.
function flowIsInv(d) {
  if (d.batteryless === true) return true;   // Gerät ohne Akku (erkannt)
  return (d.soc === null || d.soc === undefined) && !(Number(d.capacityKwh) > 0);
}
function flowInvSolar(d) {
  return (Number(d.solarPower) || 0) + Math.max(0, -(Number(d.gridOffPower) || 0));
}

class ZoFlow extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._built = false;
    this._devs = -1;
    this._anim = {};
    this._fullShow = {};
    this._voltShow = {};   // Kachel: true = Min./Max.-Zellspannung statt Ladestand
    this._raf = null;
  }

  setState(st) {
    if (!st) return;
    this._st = st;
    const n = (st.devices || []).length;
    const invSig = (st.devices || []).map((d) => (flowIsInv(d) ? 1 : 0)).join('');
    const loadSig = (st.loads || []).map((l) => l.id + ':' + l.icon + ':' + (l.includeInHouse === false ? 'g' : 'h') + ':' + (l.kind || 'load')).join('|');
    if (!this._built || this._devs !== n || this._invSig !== invSig || this._loadSig !== loadSig) this._build();
    this._update();
    this._syncDetail();
  }

  _$(s) { return this.shadowRoot.querySelector(s); }
  _$$(s) { return [...this.shadowRoot.querySelectorAll(s)]; }

  _build() {
    try { if (document.documentElement.classList.contains('silk')) this.classList.add('silk'); } catch (e) {}
    this._anim = {};
    this._wxKey = null;
    this._cloudKey = null;
    if (this._wxLevel === undefined) {
      this._wxLevel = 2; // 0 = aus, 1 = low, 2 = voll
      try { const sv = localStorage.getItem('zo_wx'); if (sv === '0' || sv === '1' || sv === '2') this._wxLevel = Number(sv); } catch (e) { /* egal */ }
      try { const m = /[?&]wxlevel=([012])/i.exec(location.search); if (m) this._wxLevel = Number(m[1]); } catch (e) { /* egal */ }
      this._wxOff = this._wxLevel === 0;
    }
    if (this._raf) { cancelAnimationFrame(this._raf); this._raf = null; }
    const st = this._st;
    const devices = st.devices || [];
    this._devs = devices.length;
    this._invSig = devices.map((d) => (flowIsInv(d) ? 1 : 0)).join('');
    this._loadSig = (st.loads || []).map((l) => l.id + ':' + l.icon + ':' + (l.includeInHouse === false ? 'g' : 'h') + ':' + (l.kind || 'load')).join('|');
    const loadsHtml = (st.loads || []).length ? '<div class="loads">' + (st.loads || []).map((l, i) => `
      <div class="node load k-${l.kind || 'load'}" data-k="load${i}" data-i="${i}" data-g="${l.includeInHouse === false ? 'g' : 'h'}" style="--c:var(--load)">
        <div class="n-top"><span class="ico">${LOAD_ICONS[l.icon] || LOAD_ICONS.plug}</span><span class="lbl">${escHtml(l.label)}</span></div>
        <div class="val"><span class="num">—</span><span class="unit">W</span></div>
        <div class="tag"></div>
        <div class="sub"></div>
      </div>`).join('') + '</div>' : '';

    const bats = devices.map((d, i) => {
      const inv = flowIsInv(d);
      const out = d.participates === false;
      return `
      <div class="node bat" data-k="bat${i}" data-i="${i}" style="--c:var(--bat)">
        <div class="n-top"><span class="ico">${ICON_BAT}</span><span class="lbl">${escHtml(d.label)}</span><span class="conn" data-conn=""></span>${out ? '<span class="no-part" title="Nimmt nicht an der Steuerung teil – nur Anzeige">↺</span>' : ''}</div>
        ${inv ? '' : `<div class="full-line" data-full="${i}" title="Letzte Vollladung (100 %) – antippen für Datum">—</div>`}
        <div class="val"><span class="num">—</span><span class="unit">W</span></div>
        <div class="tag"></div>
        ${inv ? '' : `<div class="soc" title="Antippen: Zellspannung (min/max) ⇄ Ladestand"><div class="soc-fill"></div><div class="soc-low"></div><div class="soc-high"></div><div class="volt-band"></div></div>
        <div class="soc-row" title="Antippen: Zellspannung (min/max) ⇄ Ladestand"><span class="soc-lbl">Ladestand</span><b class="soc-txt">—</b></div>
        <div class="avail"><span class="avail-lbl">verfügbar</span><b class="avail-kwh">—</b></div>`}
      </div>`;
    }).join('');

    const links = ['pv', 'grid', ...devices.map((_, i) => 'bat' + i)];

    this.shadowRoot.innerHTML = `
      <style>${FLOW_CSS}</style>
      <div class="wrap">
        <div class="sky" aria-hidden="true">
          <div class="sky-stars"><canvas class="st"></canvas><canvas class="tw"></canvas></div>
          <div class="sky-sun"><img class="sun-tex" src="${SUN_IMG}" alt=""></div>
          <div class="sky-moon"><svg viewBox="-22 -22 44 44">
            <defs>
              <radialGradient id="mhalo" r=".5"><stop offset=".3" stop-color="#dfe6f5" stop-opacity=".22"/><stop offset=".6" stop-color="#dfe6f5" stop-opacity=".07"/><stop offset="1" stop-color="#dfe6f5" stop-opacity="0"/></radialGradient>
              <radialGradient id="mlit" cx=".42" cy=".4" r=".78"><stop offset="0" stop-color="#fcf9ea"/><stop offset=".65" stop-color="#e8e3cb"/><stop offset="1" stop-color="#cdc7ab"/></radialGradient>
              <radialGradient id="mmar"><stop offset="0" stop-color="#6f6c60" stop-opacity=".5"/><stop offset=".6" stop-color="#6f6c60" stop-opacity=".3"/><stop offset="1" stop-color="#6f6c60" stop-opacity="0"/></radialGradient>
              <radialGradient id="mcr"><stop offset=".55" stop-color="#fff" stop-opacity="0"/><stop offset=".8" stop-color="#fff" stop-opacity=".22"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></radialGradient>
              <clipPath id="mclip"><path class="moon-lit" d=""></path></clipPath>
              <clipPath id="mdisc"><circle r="18"></circle></clipPath>
            </defs>
            <circle r="46" fill="url(#mhalo)"></circle>
            <circle class="moon-bg" r="18"></circle>
            <g clip-path="url(#mdisc)"><image class="moon-dim" href="${MOON_IMG}" x="-18" y="-18" width="36" height="36" opacity=".16"></image></g>
            <g clip-path="url(#mclip)"><image href="${MOON_IMG}" x="-18" y="-18" width="36" height="36"></image></g>
          </svg></div>
          <div class="sky-clouds"></div>
          <div class="sky-fog"></div>
          <canvas class="sky-wx"></canvas>
          <div class="sky-flash"></div>
        </div>
        <div class="content">
        <header>
          <div class="title"><span class="live"></span><span class="clock"></span><span class="temp" title="Klick: Wetter aus / low / voll"></span><span class="brand" title="Klick: Bereiche unter dem Energiefluss ein-/ausblenden" onclick="toggleBelow()"><img class="fws" src="deko-ny.png" alt="" draggable="false"><span class="brand-z">Z<svg class="ears" viewBox="0 0 32 34" aria-hidden="true"><g transform="rotate(-14 10 20)"><ellipse cx="10" cy="19" rx="4.8" ry="15" fill="#f2f2f2"/><ellipse cx="10" cy="21" rx="2.4" ry="10.5" fill="#f3a9c0"/></g><g transform="rotate(12 22 20)"><ellipse cx="22" cy="19" rx="4.8" ry="15" fill="#f2f2f2"/><ellipse cx="22" cy="21" rx="2.4" ry="10.5" fill="#f3a9c0"/></g></svg><svg class="egg" viewBox="0 0 14 18" aria-hidden="true"><ellipse cx="7" cy="9.5" rx="6.2" ry="8" fill="#f7d6e0"/><path d="M2.2 8 Q4 6 6 8 T10 8 T12.6 7.6" stroke="#7ee787" stroke-width="1.6" fill="none"/><path d="M1.6 12 Q4 10 6.5 12 T11.8 12" stroke="#f6c453" stroke-width="1.6" fill="none"/></svg></span>EN <span class="brand-o">O<svg class="hat" viewBox="0 0 40 30" aria-hidden="true"><path d="M3 24 L13 7 Q20 1 29 5 Q36 9 34 21 Z" fill="#d63a3a"/><path d="M11 12 Q18 7 26 9" stroke="#f3f3f3" stroke-width="3" fill="none" opacity=".85"/><rect x="1" y="20" width="35" height="8" rx="4" fill="#f7f7f7"/><circle cx="31" cy="4" r="4" fill="#f7f7f7"/></svg></span>N<span class="brand-e">E</span></span><span class="wx-demo"></span></div>
          <slot name="appbar"></slot>
        </header>
        <div class="stage">
          <svg class="links">${links.map((k) => `<g class="link" data-l="${k}" style="--c:var(--pv)"><path class="track"/><path class="flow"/></g>`).join('')}</svg>
          <div class="layout${(st.loads || []).length ? ' hl' : ''}">
            <div class="node pv" data-k="pv" style="--c:var(--pv)">
              <div class="n-top"><span class="ico">${ICON_PV}</span><span class="lbl">Solar</span></div>
              <div class="val"><span class="num">—</span><span class="unit">W</span></div>
              <div class="tag"></div>
              <div class="sub"></div>
            </div>
            <div class="node grid" data-k="grid" style="--c:var(--imp)">
              <div class="n-top"><span class="ico">${ICON_GRID}</span><span class="lbl">Netz</span></div>
              <div class="val"><span class="num">—</span><span class="unit">W</span></div>
              <div class="tag"></div>
              <div class="sub"></div>
            </div>
            <div class="bats">${bats}</div>
            <div class="hub-wrap">
              <div class="hub">
                <svg class="ring" viewBox="0 0 120 120">
                  <circle class="orbit" cx="60" cy="60" r="58.5"/>
                  <circle class="ring-bg" cx="60" cy="60" r="52"/>
                  <circle class="seg" data-g="pv" cx="60" cy="60" r="52" pathLength="100" style="color:rgb(var(--pv))"/>
                  <circle class="seg" data-g="bat" cx="60" cy="60" r="52" pathLength="100" style="color:rgb(var(--dis))"/>
                  <circle class="seg" data-g="grid" cx="60" cy="60" r="52" pathLength="100" style="color:rgb(var(--imp))"/>
                </svg>
                <div class="core" data-k="hub">
                  <span class="hico">${ICON_HOME}</span>
                  <div class="val"><span class="num">—</span><span class="unit">W</span></div>
                  <div class="hub-lbl">Verbrauch</div>
                </div>
              </div>
              <div class="mix">
                <span class="aut-pill">Autarkie <b data-p="aut">—</b></span>
                <div class="mix-row">
                  <span style="--c:var(--pv)"><i></i>Solar<b data-m="pv">—</b></span>
                  <span style="--c:var(--bat)"><i></i>Batterie<b data-m="bat">—</b></span>
                  <span style="--c:var(--imp)"><i></i>Netz<b data-m="grid">—</b></span>
                </div>
              </div>
            </div>
          ${loadsHtml}
          </div>
        </div>
        <footer>
          <div class="stat" data-s="pv" style="--c:var(--pv)"><span><i></i>Solar heute</span><b>—</b></div>
          <div class="stat" data-s="imp" style="--c:var(--imp)"><span><i></i>Bezug heute</span><b>—</b></div>
          <div class="stat" data-s="exp" style="--c:var(--exp)"><span><i></i>Einspeisung heute</span><b>—</b></div>
          <div class="stat" data-s="batc" style="--c:var(--chg)"><span><i></i>Batterie geladen</span><b>—</b></div>
          <div class="stat" data-s="batd" style="--c:var(--dis)"><span><i></i>Batterie entladen</span><b>—</b></div>
          <div class="stat" data-s="home" style="--c:var(--home)"><span><i></i>Haus heute</span><b>—</b></div>
          <div class="footslot"><slot name="foot"></slot></div>
        </footer>
        </div>
      </div>
      <dialog class="det">
        <div class="det-h"><span class="det-t">Details</span><button class="det-x" aria-label="Schließen">×</button></div>
        <div class="det-b"></div>
      </dialog>`;

    this._built = true;
    { const w0 = this._$('.wrap'); if (w0) { w0.classList.toggle('wx-low', this._wxLevel === 1); w0.classList.toggle('wx-off', this._wxLevel === 0); } }

    // Klicks: Kacheln/Hub → Detail-Fenster
    this._$$('.node').forEach((el) => el.addEventListener('click', () => this._openDetail(el.dataset.k)));
    const tempEl = this._$('.temp');
    if (tempEl) tempEl.addEventListener('click', (e) => { e.stopPropagation(); this._setWxLevel((this._wxLevel + 1) % 3, true); });
    this._$$('.full-line').forEach((el) => el.addEventListener('click', (e) => {
      e.stopPropagation();
      const i = Number(el.dataset.full);
      this._fullShow[i] = !this._fullShow[i];
      if (this._st) this._update();
    }));
    // Klick auf die SoC-Leiste (bzw. die Zeile "Ladestand"): Kachel wechselt zwischen Ladestand und Min./Max.-Zellspannung
    this._$$('.node.bat').forEach((node) => {
      const i = Number(node.dataset.i);
      node.querySelectorAll('.soc, .soc-row').forEach((el) => el.addEventListener('click', (e) => {
        e.stopPropagation();
        this._voltShow[i] = !this._voltShow[i];
        if (this._st) this._update();
      }));
    });
    const core = this._$('.core');
    if (core) core.addEventListener('click', () => this._openDetail('hub'));
    const dlg = this._$('dialog.det');
    if (dlg) {
      dlg.querySelector('.det-x').addEventListener('click', () => dlg.close());
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
      // Verspätet zugestelltes 'close' eines früher geschlossenen Dialogs darf bei einem wieder geöffneten Popup
      // keine laufenden Regler-Countdowns/Refresh-Timer beenden.
      dlg.addEventListener('close', () => { if (dlg.open) return; this._devInfo = {}; this._socStop(); this._spStop(); this._stopDetailRefresh(); });
      const detBody = dlg.querySelector('.det-b');
      if (detBody) detBody.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (btn) this._ctlClick(btn);
      });
      if (detBody) detBody.addEventListener('input', (e) => {
        const r = e.target && e.target.closest ? e.target.closest('input.ctl-soc-r') : null;
        if (!r) return;
        if (r.classList.contains('ctl-soc-sp')) this._spSlide(r);
        else this._socSlide(r);
      });
    }
    this._fitFill();
    this._layout();
  }

  _setNum(sel, v) {
    const el = this._$(sel);
    if (!el) return;
    const target = Math.abs(Number(v) || 0);
    const n = el.querySelector('.num');
    const u = el.querySelector('.unit');
    const f = fmtW(target);
    let a = this._anim[sel];
    if (!a) a = this._anim[sel] = { cur: target, target: null };
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm || Math.abs(target - a.cur) < Math.max(50, Math.abs(a.cur) * 0.15)) {
      a.cur = target;
      a.target = null;
      if (n && n.textContent !== f.num) n.textContent = f.num;
      if (u && u.textContent !== f.unit) u.textContent = f.unit;
      return;
    }
    a.from = a.cur;
    a.target = target;
    a.t0 = performance.now();
    a.numEl = n;
    a.unitEl = u;
    if (!this._raf) this._raf = requestAnimationFrame((t) => this._tickAnim(t));
  }

  _tickAnim(now) {
    this._raf = null;
    let running = false;
    for (const a of Object.values(this._anim)) {
      if (a.target === null || a.target === undefined || a.t0 === undefined) continue;
      const p = Math.min(1, (now - a.t0) / 900);
      const e = 1 - Math.pow(1 - p, 3);
      a.cur = a.from + (a.target - a.from) * e;
      const f = fmtW(a.cur);
      if (a.numEl && a.numEl.textContent !== f.num) a.numEl.textContent = f.num;
      if (a.unitEl && a.unitEl.textContent !== f.unit) a.unitEl.textContent = f.unit;
      if (p < 1) running = true;
      else { a.cur = a.target; a.target = null; }
    }
    if (running) this._raf = requestAnimationFrame((t) => this._tickAnim(t));
  }

  _update() {
    const st = this._st;
    const pv = Number(st.totals?.pv) || 0;
    const gridOk = !!st.grid?.online;
    const grid = gridOk ? Number(st.grid.power) || 0 : 0;
    const dis = Number(st.totals?.discharge) || 0;
    const chg = Number(st.totals?.charge) || 0;
    const imp = Math.max(0, grid);
    const exp = Math.max(0, -grid);
    const invSolarSum = (st.devices || []).reduce((a, d) => a + (flowIsInv(d) ? flowInvSolar(d) : 0), 0);
    const home = Math.max(0, (pv - invSolarSum) + imp + dis - exp - chg - flowExclW(st));
    const t = st.today || null;

    this._$$('.node.load').forEach((el) => {
      const l = (st.loads || [])[Number(el.dataset.i)];
      if (!l) return;
      const num = el.querySelector('.val .num'), tag = el.querySelector('.tag'), sub = el.querySelector('.sub');
      if (num) num.textContent = l.available ? fmtW(l.powerW).num : '—';
      const unit = el.querySelector('.val .unit'); if (unit && l.available) unit.textContent = fmtW(l.powerW).unit;
      const isSolar = l.kind === 'solar', isBat = l.kind === 'battery';
      if (tag) tag.textContent = !l.available ? 'NICHT ERREICHBAR' : isSolar ? (l.running ? 'ERZEUGT' : 'RUHT') : isBat ? (l.running ? (l.powerW > 0 ? 'LÄDT' : 'ENTLÄDT') : 'RUHT') : l.running ? (l.icon === 'car' ? 'LÄDT' : 'LÄUFT') : l.on ? 'AN' : 'AUS';
      if (sub) {
        const hm = (ts) => new Date(ts * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        const dm = (ts) => new Date(ts * 1000).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
        if (!l.available) sub.textContent = '';
        else if (isSolar) sub.textContent = 'heute ' + fmtKwh(l.todayKwh) + ' kWh';
        else if (isBat) sub.textContent = 'geladen ' + fmtKwh(l.todayKwh) + ' · entl. ' + fmtKwh(l.todayKwh2);
        else if (l.mode === 'sessions') {
          if (l.running && l.session) sub.textContent = 'Ladevorgang ' + fmtKwh(l.session.kwh) + ' kWh · seit ' + hm(l.session.start);
          else if (l.lastSession && l.lastSession.end) sub.textContent = 'zuletzt ' + fmtKwh(l.lastSession.kwh) + ' kWh · ' + dm(l.lastSession.start);
          else sub.textContent = 'noch kein Vorgang';
        } else {
          const last = l.lastSession && l.lastSession.end ? ' · zuletzt ' + fmtKwh(l.lastSession.kwh) + ' kWh' : '';
          sub.textContent = 'heute ' + fmtKwh(l.todayKwh) + ' kWh' + (l.running && l.session ? ' · Vorgang ' + fmtKwh(l.session.kwh) + ' kWh' : last);
        }
      }
      el.classList.toggle('run', !!l.running);
      el.classList.toggle('off', !l.available || (!l.on && !l.running));
    });

    const clk = this._$('.clock');
    if (clk) clk.textContent = fmtClock();
    const tmpEl = this._$('.temp');
    if (tmpEl) {
      const wt = st.weather && typeof st.weather.temperature === 'number' ? st.weather.temperature : null;
      tmpEl.textContent = wt === null ? '' : (wt.toFixed(1).replace('.', ',') + ' °C');
    }
    // Saison-Deko am Z: Weihnachtsmütze (20.11.-30.12.), Feuerwerk (31.12./1.1.), Hasenohren + Ei (Ostern)
    {
      const brand = this._$('.brand');
      if (brand) {
        const n = new Date();
        const mm = n.getMonth() + 1, dd = n.getDate();
        const newyear = (mm === 12 && dd === 31) || (mm === 1 && dd === 1); // Silvester/Neujahr: Mütze weg, Feuerwerk
        const xmas = !newyear && ((mm === 12 && dd <= 30) || (mm === 11 && dd >= 20));   // Mütze bis 30.12., danach Silvester/Neujahr, dann normal bis Ostern
        // Ostersonntag (Gregorianisch)
        const yy = n.getFullYear();
        const a = yy % 19, b = Math.floor(yy / 100), c = yy % 100, d2 = Math.floor(b / 4), e2 = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d2 - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e2 + 2 * i - h - k) % 7, m2 = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m2 + 114) / 31), day = ((h + l - 7 * m2 + 114) % 31) + 1;
        const eDays = Math.round((Date.UTC(yy, mm - 1, dd) - Date.UTC(yy, mo - 1, day)) / 86400000);
        const easter = eDays >= -2 && eDays <= 1;
        brand.classList.toggle('xmas', xmas);
        brand.classList.toggle('newyear', newyear);
        brand.classList.toggle('easter', !xmas && !newyear && easter);
      }
    }
    const live = this._$('.live');
    if (live) {
      live.style.setProperty('--lv', st.dryRun ? 'var(--imp)' : 'var(--exp)');
      live.title = st.dryRun ? 'DRYRUN — schreibt nichts' : 'ON — Regler scharf';
    }

    // PV
    const pvNode = this._$('.node.pv');
    this._setNum('.node.pv', pv);
    pvNode.classList.toggle('on', pv > 20);
    pvNode.querySelector('.tag').textContent = pv > 20 ? 'Erzeugung' : 'Inaktiv';
    const fc = st.forecast || null;
    let pvSubHtml = t ? `<div class="sr"><span>heute</span><b>${fmtKwh(t.pv_kwh)} kWh</b></div>` : '';
    if (fc && fc.today_kwh !== null && fc.today_kwh !== undefined) {
      pvSubHtml += `<div class="sr"><span>Prognose</span><b>${fmtKwh(fc.today_kwh)} kWh</b></div>`;
    }
    if (fc && fc.tomorrow_kwh !== null && fc.tomorrow_kwh !== undefined) {
      pvSubHtml += `<div class="sr"><span>Prognose morgen</span><b>${fmtKwh(fc.tomorrow_kwh)} kWh</b></div>`;
    }
    pvNode.querySelector('.sub').innerHTML = pvSubHtml;

    // Netz
    const gridNode = this._$('.node.grid');
    gridNode.style.setProperty('--c', gridOk ? (grid >= 0 ? 'var(--imp)' : 'var(--exp)') : 'var(--mut)');
    if (gridOk && Math.abs(grid) > 20) {
      this._setNum('.node.grid', Math.abs(grid));
      gridNode.classList.add('on');
      gridNode.querySelector('.tag').textContent = grid >= 0 ? 'Bezug' : 'Einspeisung';
    } else {
      // innerhalb ±20 W: echten Netzwert zeigen (nicht 0), Kachel ruhig, Hinweis "Ausgeglichen"
      this._setNum('.node.grid', gridOk ? Math.abs(grid) : 0);
      gridNode.classList.remove('on');
      gridNode.querySelector('.tag').textContent = gridOk ? 'Ausgeglichen' : 'Offline';
    }
    const soll = Math.round(Number(st.setpoint ?? 0));
    gridNode.querySelector('.sub').innerHTML =
      `<div class="sr"><span>Sollwert</span><b>${soll} W</b></div>` +
      (t
        ? `<div class="sr"><span>Bezug</span><b>${fmtKwh(t.grid_import_kwh)} kWh</b></div><div class="sr"><span>Einspeisung</span><b>${fmtKwh(t.grid_export_kwh)} kWh</b></div>`
        : '');

    // Batterien
    (st.devices || []).forEach((d, i) => {
      const node = this._$(`.node.bat[data-k="bat${i}"]`);
      if (!node) return;
      const chgP = Number(d.outputPackPower) || 0;
      // Akku-Entladen: packInputPower (Fallback outputHomePower, falls älteres Gerät kein packInputPower liefert)
      const disP = Number(d.packInputPower ?? d.outputHomePower) || 0;
      const p = disP - chgP;
      const charging = p < -20;
      const discharging = p > 20;
      // Manueller Betrieb gilt sofort (auch bevor die Leistung messbar fließt, z. B. im DryRun)
      const manC = d.available === true && d.manualActive === true;
      const manD = d.available === true && !manC && (Number(d.manualDischargeW) || 0) > 0;
      const chgV = charging || manC;
      const disV = discharging || manD;
      node.classList.toggle('on', d.available && (chgV || disV));
      node.classList.toggle('manual', manC || manD);
      const np = d.participates === false;      // aus der Steuerung genommen: nur Anzeige (lila)
      node.classList.toggle('nopart', np);
      const calib = d.calibActive === true;
      node.classList.toggle('charging', chgV || calib);
      node.style.setProperty('--c', np ? 'var(--np)' : calib ? 'var(--imp)' : chgV ? 'var(--chg)' : disV ? 'var(--dis)' : 'var(--bat)');
      // Anbindungs-Symbol (HTTP lokal / MQTT lokal / Zendure-Cloud) live aktualisieren
      {
        const cn = ICON_CONN[d.connection] ? d.connection : '';   // unbekannt (z. B. ESP-Edition ohne Feld): kein Symbol
        const el = node.querySelector('.conn');
        if (el && !cn) { el.style.display = 'none'; el.dataset.conn = ''; }
        else if (el && el.dataset.conn !== cn) {
          el.style.display = '';
          el.dataset.conn = cn;
          el.innerHTML = ICON_CONN[cn];
          el.title = 'Anbindung: ' + CONN_TXT[cn];
          el.classList.toggle('via-cloud', cn === 'cloud');
        }
      }
      // Abzeichen "nimmt nicht an der Steuerung teil" live setzen/entfernen (Kachel wird nicht neu aufgebaut)
      {
        const top = node.querySelector('.n-top');
        let badge = node.querySelector('.no-part');
        if (d.participates === false) {
          if (!badge && top) { badge = document.createElement('span'); badge.className = 'no-part'; badge.title = 'Nimmt nicht an der Steuerung teil – nur Anzeige'; badge.textContent = '↺'; top.appendChild(badge); }
        } else if (badge) badge.remove();
      }
      if (d.available) this._setNum(`.node.bat[data-k="bat${i}"]`, Math.abs(p));
      else {
        const selB = `.node.bat[data-k="bat${i}"]`;
        this._anim[selB] = { cur: 0, target: null };
        const n = node.querySelector('.num'); if (n) n.textContent = '–';
        const u = node.querySelector('.unit'); if (u) u.textContent = '';
      }
      node.querySelector('.tag').textContent = !d.available ? 'Offline' : np ? 'Nur Anzeige' : manC ? 'Manuell laden' : manD ? 'Manuell entladen' : calib ? 'Kalibrierung' : charging ? 'Ladung' : discharging ? 'Entladung' : 'Inaktiv';
      const fill = node.querySelector('.soc-fill');
      if (fill) fill.style.width = Math.max(0, Math.min(100, d.soc || 0)) + '%';
      const lowEl = node.querySelector('.soc-low');
      const highEl = node.querySelector('.soc-high');
      if (lowEl) lowEl.style.width = Math.max(0, Math.min(100, d.minSoc || 0)) + '%';
      if (highEl) highEl.style.width = Math.max(0, Math.min(100, 100 - (d.maxSoc ?? 100))) + '%';
      const socB = node.querySelector('.soc-txt');
      if (socB) socB.textContent = !d.available || d.soc === null || d.soc === undefined ? '–' : `${d.soc} %`;
      const avB = node.querySelector('.avail-kwh');
      if (avB) {
        const cap = Number(d.capacityKwh) || 0;
        const avail = cap > 0 ? Math.max(0, ((d.soc - (d.minSoc ?? 0)) / 100) * cap) : null;
        avB.textContent = d.available ? (avail === null ? '—' : fmtKwh(avail) + ' kWh') : '–';
      }
      // Ansicht Zellspannung: kleinste/größte Zellspannung über alle Packs des Geräts (Klick auf die SoC-Leiste)
      {
        const vOn = !!(this._voltShow && this._voltShow[i]);
        node.classList.toggle('volt', vOn);
        const l1 = node.querySelector('.soc-lbl'), l2 = node.querySelector('.avail-lbl');
        if (l1) l1.textContent = vOn ? 'Min.\u00a0Volt' : 'Ladestand';
        if (l2) l2.textContent = vOn ? 'Max.\u00a0Volt' : 'verfügbar';
        if (vOn) {
          let vmin = null, vmax = null;
          for (const pk of (d.packs || [])) {
            const a = pk.minVolt === null || pk.minVolt === undefined ? NaN : Number(pk.minVolt);
            const b = pk.maxVolt === null || pk.maxVolt === undefined ? NaN : Number(pk.maxVolt);
            if (isFinite(a) && a > 0) vmin = vmin === null ? a : Math.min(vmin, a);
            if (isFinite(b) && b > 0) vmax = vmax === null ? b : Math.max(vmax, b);
          }
          if (!d.available) { vmin = null; vmax = null; }
          if (socB) socB.textContent = vmin === null ? '–' : fmtKwh(vmin) + '\u00a0V';
          if (avB) avB.textContent = vmax === null ? '–' : fmtKwh(vmax) + '\u00a0V';
          // Band zwischen kleinster und größter Zellspannung auf der Skala 2,8 V … 3,7 V (bei höherer Spannung bis 4,3 V)
          const band = node.querySelector('.volt-band');
          if (band) {
            const lo = 2.8, hi = (vmax !== null && vmax > 3.7) ? 4.3 : 3.7;
            const pc = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
            if (vmin === null || vmax === null) { band.style.left = '0%'; band.style.width = '0%'; }
            else { band.style.left = pc(vmin).toFixed(1) + '%'; band.style.width = Math.max(1.5, pc(vmax) - pc(vmin)).toFixed(1) + '%'; }
          }
        }
      }
      // Letzte Vollladung (100 %): "vor 1 Tag" usw. + Farbe wie Surfer (frisch/alternd/alt)
      const fullEl = node.querySelector('.full-line');
      if (fullEl) {
        fullEl.classList.remove('fresh', 'aging', 'stale');
        const raw = d.lastFull == null ? '' : String(d.lastFull).trim();
        let y = 0, mo = 0, dy = 0;
        if (/^\d{4}-\d{2}-\d{2}/.test(raw)) { y = +raw.slice(0, 4); mo = +raw.slice(5, 7); dy = +raw.slice(8, 10); }
        else if (/^\d{8}$/.test(raw)) { y = +raw.slice(0, 4); mo = +raw.slice(4, 6); dy = +raw.slice(6, 8); }
        if (!y || !mo || !dy) {
          fullEl.textContent = '100 %: noch nicht erfasst';
        } else {
          const now = new Date();
          const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
          const age = Math.round((todayUtc - Date.UTC(y, mo - 1, dy)) / 86400000);
          if (age < 0) fullEl.textContent = '100 %: Datum ungültig';
          else {
            fullEl.classList.add(age < 7 ? 'fresh' : (age <= 20 ? 'aging' : 'stale'));
            if (this._fullShow && this._fullShow[i]) {
              fullEl.textContent = '100 %: ' + String(dy).padStart(2, '0') + '.' + String(mo).padStart(2, '0') + '.' + y;
            } else {
              fullEl.textContent = '100 %: ' + (age === 0 ? 'heute' : age === 1 ? 'vor 1 Tag' : 'vor ' + age + ' Tagen');
            }
          }
        }
      }
    });

    // Hub
    this._setNum('.hub-wrap .hub .core', home);
    // Ring-Anteile: nur der Solar-Anteil, der tatsächlich im Haus ankommt
    // (pvHome = pv − Einspeisung − Akku-Laden), wie im Original.
    // WR-Solar (Gerät ohne Akku, z. B. Hyper via MQTT) zählt hier NICHT mit –
    // seine Ausgabe läuft bereits über dis (Batterie-Segment) ins Haus.
    // WR-Solar (Gerät ohne Akku, z. B. Hyper via MQTT) zählt nicht als Solar-Segment;
    // seine Ausgabe ins Haus läuft über dis ins blaue Entlade-Segment.
    const pvDirect = pv - invSolarSum;
    const pvDirectHome = Math.max(0, Math.min(pvDirect, pvDirect - exp - chg));
    const supply = pvDirectHome + dis + imp;
    const segs = { pv: supply > 0 ? pvDirectHome / supply : 0, bat: supply > 0 ? dis / supply : 0, grid: supply > 0 ? imp / supply : 0 };
    // Ring-Segmente wie im Original: kleine Lücken zwischen den Segmenten, runde Enden
    let start = 0;
    for (const k of ['pv', 'bat', 'grid']) {
      const seg = this._$(`.seg[data-g="${k}"]`);
      if (!seg) continue;
      const len = Math.max(0, segs[k] * 100);
      const full = len > 99.5;
      const gap = full || len < 0.5 ? 0 : Math.min(3, len - 0.05);
      const vis = Math.max(0, len - gap);
      seg.style.strokeDasharray = `${vis.toFixed(2)} ${(100 - vis).toFixed(2)}`;
      seg.style.strokeDashoffset = `${(-(start + gap / 2)).toFixed(2)}`;
      seg.style.opacity = len < 0.5 ? '0' : '1';
      start += len;
    }
    for (const k of ['pv', 'bat', 'grid']) {
      const b = this._$(`.mix b[data-m="${k}"]`);
      if (b) b.textContent = supply > 0 ? Math.round((segs[k] * 100)) + ' %' : '—';
    }
    // Farbe von Zahl + Haussymbol im Kreis nach Stromherkunft: > 50 % Solar → gelb, Batterie → blau, Netz → rot
    const coreNum = this._$('.hub-wrap .hub .core .num');
    const hico = this._$('.hub-wrap .hub .core .hico');
    let srcVar = '';
    if (supply > 0) {
      if (segs.pv > 0.5) srcVar = '--pv';
      else if (segs.bat > 0.5) srcVar = '--dis';
      else if (segs.grid > 0.5) srcVar = '--imp';
    }
    const col = srcVar ? `rgb(var(${srcVar}))` : '';
    if (coreNum && coreNum.style.color !== col) coreNum.style.color = col;
    if (hico) {
      const bg = srcVar ? `rgba(var(${srcVar}),.16)` : '';
      if (hico.style.color !== col) hico.style.color = col;
      if (hico.style.background !== bg) hico.style.background = bg;
    }

    // Pills
    const aut = home > 0 ? (1 - imp / home) * 100 : null;
    const self = pv > 0 ? (1 - exp / pv) * 100 : null;
    const pAut = this._$('[data-p="aut"]');
    const pSelf = this._$('[data-p="self"]');
    if (pAut) pAut.textContent = aut === null ? '—' : fmtPct(aut);
    if (pSelf) pSelf.textContent = self === null ? '—' : fmtPct(self);

    // Fußzeile (heute)
    const setStat = (key, text) => {
      const b = this._$(`.stat[data-s="${key}"] b`);
      if (b) b.textContent = text;
    };
    if (t) {
      setStat('pv', fmtKwh(t.pv_kwh) + ' kWh');
      setStat('imp', fmtKwh(t.grid_import_kwh) + ' kWh');
      setStat('exp', fmtKwh(t.grid_export_kwh) + ' kWh');
      setStat('batc', fmtKwh(t.charge_kwh) + ' kWh');
      setStat('batd', fmtKwh(t.discharge_kwh) + ' kWh');
      setStat('home', fmtKwh(t.home_kwh) + ' kWh');
    }

    // Links
    for (const g of this._$$('g.link')) {
      const k = g.dataset.l;
      let on = false, rev = false, color = 'var(--pv)', power = 0;
      if (k === 'pv') { on = pv > 20; power = pv; color = 'var(--pv)'; }
      else if (k === 'grid') { on = Math.abs(grid) > 20; power = Math.abs(grid); rev = grid < 0; color = grid >= 0 ? 'var(--imp)' : 'var(--exp)'; }
      else if (k.startsWith('bat')) {
        const i = Number(k.slice(3));
        const d = (st.devices || [])[i] || {};
        const chgP = Number(d.outputPackPower) || 0;
        const disP = Number(d.outputHomePower) || 0;
        const p = disP - chgP;
        on = Math.abs(p) > 20;
        power = Math.abs(p); rev = p < 0;
        if (p < 0) {
          // Farbquelle der Akku-Linie beim Laden: Solar (gelb), sonst Netzstrom (rot), sonst neutral (blau)
          if (pv > 0 && pv >= chgP) color = 'var(--pv)';
          else if (grid > 0) color = 'var(--imp)';
          else color = 'var(--chg)';
        } else {
          color = 'var(--dis)';
        }
      }
      g.classList.toggle('on', on);
      g.classList.toggle('rev', on && rev);
      g.style.setProperty('--c', color);
      g.style.setProperty('--d', Math.max(0.35, Math.min(2.6, 900 / Math.max(power, 60))).toFixed(2) + 's');
    }

    this._updateSky();
    this._applyWeather(st && st.weather);
    this._layout();
  }

  /** Sternenhimmel anzeigen (Deckkraft 0..1); zeichnet neu, wenn Standort/Größe/5-Minuten-Raster wechseln. */
  _stars(op) {
    const box = this._$('.sky-stars');
    if (!box) return;
    box.style.opacity = op > 0.02 ? op.toFixed(2) : '0';
    if (op <= 0.02) return;
    const sun = this._st && this._st.sun;
    const lat = sun && Number.isFinite(sun.lat) ? sun.lat : 52.5;
    const lon = sun && Number.isFinite(sun.lon) ? sun.lon : 13.4;
    const cs = box.querySelector('canvas.st'), ct = box.querySelector('canvas.tw');
    const bucket = Math.floor(Date.now() / 300000);
    const key = [lat, lon, bucket, cs.clientWidth, cs.clientHeight, this._wxLevel].join('|');
    if (this._starKey === key) return;
    if (drawStarfield(cs, ct, lat, lon, Date.now(), this._wxLevel === 1)) this._starKey = key;
  }

  _updateSky() {
    const st = this._st;
    const sunEl = this._$('.sky-sun');
    const moonEl = this._$('.sky-moon');
    if (!sunEl || !moonEl) return;
    const sun = st && st.sun;
    if (!sun) { sunEl.style.opacity = '0'; moonEl.style.opacity = '0'; return; }
    const now = new Date();
    let tod = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const SR = sun.sunrise, SS = sun.sunset;
    const dayLen = Math.max(1, SS - SR);
    const nightLen = Math.max(1, 1440 - dayLen);
    if (this._wxLoop) {
      // Demo: Tag = Sonnenhöchststand, Nacht = Mondhöchststand
      tod = (this._demoDay === false) ? (SS + nightLen / 2) % 1440 : SR + dayLen / 2;
    }
    const f = (tod - SR) / dayLen;
    const isDay = f >= 0 && f <= 1;
    const g = (((tod - SS) % 1440) + 1440) % 1440 / nightLen;

    // Himmel-Helligkeit: Tag heller, Nacht dunkler
    {
      const wrapEl = this._$('.wrap');
      if (wrapEl) {
        let dayness = this._wxLoop ? (this._demoDay === false ? -1 : 1) : (isDay ? Math.sin(Math.PI * f) : -Math.sin(Math.PI * g));
        // Gewitter: Himmel auch tagsüber dunkel (düster)
        if (this._wxKey === 'storm' && dayness > 0) dayness *= 0.18;
        const t = Math.max(0, Math.min(1, (dayness + 1) / 2));
        const mix = (a, b) => {
          const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
          return `rgb(${c[0]},${c[1]},${c[2]})`;
        };
        wrapEl.style.setProperty('--bg1', mix([8, 13, 26], [38, 58, 98]));
        wrapEl.style.setProperty('--bg0', mix([3, 6, 12], [16, 28, 52]));
      }
    }

    if (isDay) {
      const x = 6 + f * 88;
      const y = 34 - Math.sin(Math.PI * f) * 24;
      sunEl.style.left = `calc(${x.toFixed(1)}% - 30px)`;
      sunEl.style.top = `calc(${y.toFixed(1)}% - 30px)`;
      sunEl.style.opacity = String(Math.max(0.35, Math.min(1, 0.25 + Math.sin(Math.PI * f) * 0.85)));
      {
        // tief stehende Sonne: gelb-weiss -> orange -> rot-orange
        const e = Math.max(0, Math.min(1, Math.sin(Math.PI * f) * 2.2)); // 0 Horizont .. 1 hoch
        const mx = (lo, hi) => lo.map((v, i2) => Math.round(v + (hi[i2] - v) * e)).join(',');
        sunEl.style.setProperty('--s0', mx([255, 214, 150], [255, 253, 240]));
        sunEl.style.setProperty('--s1', mx([255, 170, 80], [255, 236, 170]));
        sunEl.style.setProperty('--s2', mx([245, 110, 45], [255, 206, 106]));
        sunEl.style.setProperty('--s3', mx([205, 70, 30], [255, 170, 70]));
        sunEl.style.setProperty('--sg', mx([255, 110, 50], [255, 190, 90]));
      }
      moonEl.style.opacity = '0';
      this._stars(0);
    } else {
      const x = 6 + g * 88;
      const y = 34 - Math.sin(Math.PI * g) * 24;
      moonEl.style.left = `calc(${x.toFixed(1)}% - 27px)`;
      moonEl.style.top = `calc(${y.toFixed(1)}% - 27px)`;
      moonEl.style.opacity = '0.9';
      sunEl.style.opacity = '0';
      // Mondphase (synodischer Monat ab Neumond 6.1.2000)
      const SYN = 29.530588853;
      const mAge = ((((now.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000) % SYN) + SYN) % SYN;
      const mp = mAge / SYN, waxing = mp < 0.5, crescent = mp < 0.25 || mp > 0.75;
      const mrx = (18 * Math.abs(Math.cos(2 * Math.PI * mp))).toFixed(2);
      const dPath = waxing
        ? `M0 -18 A18 18 0 0 1 0 18 A${mrx} 18 0 0 ${crescent ? 0 : 1} 0 -18 Z`
        : `M0 -18 A18 18 0 0 0 0 18 A${mrx} 18 0 0 ${crescent ? 1 : 0} 0 -18 Z`;
      this.shadowRoot.querySelectorAll('.sky-moon .moon-lit').forEach((pth) => pth.setAttribute('d', dPath));
      {
        // Sterne: nachts sichtbar, bei Wolken/Nebel/Regen kaum, bei hellem Mond schwächer
        const illum = (1 - Math.cos(2 * Math.PI * mp)) / 2;
        const wxk = this._wxKey || 'clear';
        const wxf = ({ clear: 1, partly: 0.9, cloudy: 0.65, fog: 0.5, rain: 0.45, snow: 0.45, storm: 0.35 })[wxk] ?? 0.65;
        this._stars(Math.min(1, Math.sin(Math.PI * g) * 3) * wxf * (1 - 0.4 * illum));
      }
    }
  }

  // ---- Wetter-Hintergrund (dezent) ------------------------------------------
  _applyWeather(wx) {
    // Demo-Schleife (?wxloop=1): alle 20 s der nächste Wetter-Effekt
    if (!this._wxLoop && typeof location !== 'undefined') {
      try { this._wxLoop = /wxloop/i.test(location.href); const dm = /wxloop=(\d+)/i.exec(location.href); this._wxLoopMs = dm ? Math.max(1, Number(dm[1])) * 1000 : 20000; } catch (e) { this._wxLoop = false; }
      this._wxIdx = 0;
    }
    if (this._wxLoop) {
      const LOOP = ['clear', 'partly', 'cloudy', 'fog', 'rain', 'snow', 'storm'];
      const total = LOOP.length * 2;
      if (this._demoDay === undefined) this._demoDay = true;
      if (!this._wxTimer) {
        this._wxTimer = setInterval(() => {
          this._wxIdx = (this._wxIdx + 1) % total;
          this._wxKey = null;
          this._applyWeather(this._st && this._st.weather);
          this._updateSky();
        }, this._wxLoopMs || 20000);
      }
      const k = this._wxIdx % total;
      this._demoDay = k < LOOP.length;
      wx = Object.assign({}, wx || {}, { effect: LOOP[k % LOOP.length] });
    }
    const eff = wx && wx.effect ? wx.effect : 'clear';
    const lbl = this._$('.wx-demo');
    if (lbl) {
      if (this._wxLoop) {
        const names = { clear: 'Klar', partly: 'Teilweise bewölkt', cloudy: 'Bewölkt', fog: 'Nebel', rain: 'Regen', snow: 'Schnee', storm: 'Gewitter' };
        lbl.textContent = 'Demo: ' + (names[eff] || eff) + ' · ' + (this._demoDay ? 'Tag' : 'Nacht') + ' · ' + ['Aus', 'Low', 'Voll'][this._wxLevel];
        lbl.classList.add('on');
      } else {
        lbl.classList.remove('on');
      }
    }
    const cloud = wx ? Math.max(0, Math.min(100, Number(wx.cloudCover) || 0)) : 0;
    const key = eff + ':' + this._wxLevel;
    if (this._wxKey === key) return;
    this._wxKey = key;
    const cloudsEl = this._$('.sky-clouds');
    const fogEl = this._$('.sky-fog');
    const canvas = this._$('.sky-wx');
    if (!cloudsEl || !fogEl || !canvas) return;

    // Wolken: leicht bewölkt = wenige, bedeckt/Regen = mehr
    // Bei Wechsel: alte Schicht 6 s ausblenden, neue Schicht darüber 6 s einblenden
    const showClouds = ['partly', 'cloudy', 'rain', 'snow', 'storm', 'fog'].includes(eff);
    const low = this._wxLevel === 1;
    const n = eff === 'partly' ? 3 : 6;
    const cloudKey = showClouds ? eff + ':' + n + ':' + this._wxLevel : 'none';
    if (this._cloudKey !== cloudKey) {
      this._cloudKey = cloudKey;
      for (const old of [...cloudsEl.children]) {
        const cur = Number(getComputedStyle(old).opacity);
        if (old.animate) {
          const out = old.animate([{ opacity: isFinite(cur) ? cur : 1 }, { opacity: 0 }], { duration: 6000, easing: 'ease', fill: 'forwards' });
          out.onfinish = () => old.remove();
          setTimeout(() => old.remove(), 7500);
        } else {
          old.remove();
        }
      }
      if (showClouds) {
        const dim = eff === 'partly' ? 0.75 : 1;
        const shapes = [
          { top: '2%', w: '72%', h: '42%', dur: '140s', delay: '-20s', op: '.8' },
          { top: '12%', w: '58%', h: '34%', dur: '170s', delay: '-50s', op: '.7' },
          { top: '0%', w: '62%', h: '30%', dur: '155s', delay: '-70s', op: '.6' },
          { top: '22%', w: '50%', h: '26%', dur: '200s', delay: '-30s', op: '.55' },
          { top: '6%', w: '54%', h: '32%', dur: '185s', delay: '-60s', op: '.5' },
          { top: '30%', w: '44%', h: '24%', dur: '215s', delay: '-10s', op: '.45' },
        ];
        // "Bewölkt" = geschlossene Decke: zusätzliche, breite Wolkenbänder + kräftigere Opazität
        if (eff === 'cloudy') {
          shapes.push(
            { top: '-2%', w: '96%', h: '52%', dur: '120s', delay: '-15s', op: '.9' },
            { top: '16%', w: '90%', h: '46%', dur: '155s', delay: '-45s', op: '.85' },
            { top: '34%', w: '84%', h: '40%', dur: '190s', delay: '-80s', op: '.8' },
            { top: '8%', w: '78%', h: '36%', dur: '140s', delay: '-105s', op: '.75' },
          );
        }
        const layer = document.createElement('div');
        layer.className = 'layer';
        let use = eff === 'cloudy' ? shapes : shapes.slice(0, n);
        if (low) use = use.filter((_, i2) => i2 % 2 === 0);
        const cv = document.createElement('canvas');
        layer.appendChild(cv);
        this._cloudDraw(layer, cv, use.map((c) => ({ top: parseFloat(c.top) / 100, w: parseFloat(c.w) / 100, h: parseFloat(c.h) / 100, dur: parseFloat(c.dur), delay: parseFloat(c.delay), op: Math.min(0.95, Number(c.op) * dim) })));
        cloudsEl.appendChild(layer);
        if (layer.animate) layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 6000, easing: 'ease', fill: 'both' });
      }
    }

    fogEl.classList.toggle('on', eff === 'fog');

    const needCanvas = ['rain', 'snow', 'storm'].includes(eff);
    canvas.classList.toggle('on', needCanvas);
    this._wx = { effect: eff, cloud, parts: null, nextFlash: 0 };
    if (needCanvas && this._wxLevel !== 0) {
      this._wxResize();
      this._wxRun();
    } else {
      if (this._wxRaf) cancelAnimationFrame(this._wxRaf);
      this._wxRaf = 0;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  /** Zeichnet eine Wolkenschicht in ein Canvas (langsam ziehend, ~15 fps, nur solange sichtbar im DOM). */
  _cloudDraw(layer, cv, list) {
    const tex = cloudTexture();
    const g = cv.getContext('2d');
    if (!tex || !g) return;
    const t0 = performance.now();
    let last = 0;
    const frame = (now) => {
      if (!layer.isConnected) return;
      requestAnimationFrame(frame);
      if (this._wxOff || document.hidden || now - last < (this._wxLevel === 1 ? 140 : 66)) return;
      last = now;
      const cw = cv.clientWidth, ch = cv.clientHeight;
      if (!cw || !ch) return;
      const rs = this._wxLevel === 1 ? 3 : 2;
      const bw = Math.max(1, Math.round(cw / rs)), bh = Math.max(1, Math.round(ch / rs));
      if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
      g.clearRect(0, 0, bw, bh);
      const sec = (now - t0) / 1000;
      for (const c of list) {
        // Bis quadratisch wie frueher; nur bei hohen, schmalen Fenstern werden die Wolken nicht mehr in die Hoehe gezogen
        const hh = bh <= bw ? bh : Math.max(bw * 0.8, bw - (bh - bw) * 0.5);
        const W = c.w * 1.35 * bw, H = c.h * 1.88 * hh;
        const p = ((((sec - c.delay) / c.dur) % 1) + 1) % 1;
        const x = c.w * -0.175 * bw + (-1.3 + 4.3 * p) * W;
        const y = c.top * bh - c.h * hh * 0.44;
        if (x > bw || x + W < 0) continue;
        g.globalAlpha = c.op;
        g.drawImage(tex, x, y, W, H);
      }
      g.globalAlpha = 1;
    };
    requestAnimationFrame(frame);
  }

  _wxResize() {
    const canvas = this._$('.sky-wx');
    const wrapEl = this._$('.wrap');
    if (!canvas || !wrapEl) return;
    const w = Math.max(1, wrapEl.clientWidth);
    const h = Math.max(1, wrapEl.clientHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const nw = Math.round(w * dpr);
    const nh = Math.round(h * dpr);
    if (canvas.width !== nw || canvas.height !== nh) {
      canvas.width = nw;
      canvas.height = nh;
      if (this._wx) this._wx.parts = null;
    }
  }

  /** Wetter-Stufe: 0 = aus, 1 = low (wenig Effekte, schonend für schwache GPUs), 2 = voll. */
  _setWxLevel(level, save) {
    this._wxLevel = level;
    if (save) { try { localStorage.setItem('zo_wx', String(level)); } catch (e) { /* egal */ } }
    const wrapEl = this._$('.wrap');
    if (wrapEl) wrapEl.classList.toggle('wx-low', level === 1);
    this._starKey = null;
    this._wxKey = null;
    this._setWxOff(level === 0);
    if (level !== 0) { this._updateSky(); this._applyWeather(this._st && this._st.weather); }
    if (save) {
      const lbl = this._$('.wx-demo');
      if (lbl && !this._wxLoop) {
        lbl.textContent = 'Wetter: ' + ['aus', 'low', 'voll'][level];
        lbl.classList.add('on');
        clearTimeout(this._wxLblT);
        this._wxLblT = setTimeout(() => lbl.classList.remove('on'), 2000);
      }
    }
  }

  /** Wetteranimation (Hintergrund: Sonne/Mond, Wolken, Nebel, Regen/Schnee, Blitze) an/aus. */
  _setWxOff(off) {
    this._wxOff = !!off;
    const wrapEl = this._$('.wrap');
    if (wrapEl) wrapEl.classList.toggle('wx-off', this._wxOff);
    if (this._wxOff) {
      if (this._wxRaf) cancelAnimationFrame(this._wxRaf);
      this._wxRaf = 0;
    } else if (this._wx && ['rain', 'snow', 'storm'].includes(this._wx.effect)) {
      this._wxRun();
    }
  }

  _wxRun() {
    if (this._wxOff) return;
    if (!this._wx || this._wxRaf) return;
    const loop = (ts) => {
      this._wxRaf = 0;
      if (!this._wx || !['rain', 'snow', 'storm'].includes(this._wx.effect)) return;
      if (this._wxLevel === 1 && this._wxLast && ts - this._wxLast < 45) { this._wxRaf = requestAnimationFrame(loop); return; }
      this._wxLast = ts;
      this._wxDraw(ts);
      this._wxRaf = requestAnimationFrame(loop);
    };
    this._wxRaf = requestAnimationFrame(loop);
  }

  _wxDraw(ts) {
    const canvas = this._$('.sky-wx');
    const ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
    if (!canvas || !ctx) return;
    const w = canvas.width, h = canvas.height;
    const dpr = w / Math.max(1, this._$('.wrap')?.clientWidth || w);
    const state = this._wx;
    const eff = state.effect;
    const last = state.lastTs || ts;
    const dt = Math.min(0.05, Math.max(0, (ts - last) / 1000));
    state.lastTs = ts;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = w / dpr, H = h / dpr;

    if (!state.parts) {
      state.parts = { drops: [], flakes: [] };
      const lowp = this._wxLevel === 1;
      const nRain = Math.round((eff === 'storm' ? 150 : 100) * (lowp ? 0.4 : 1));
      const nSnow = lowp ? 35 : 85;
      if (eff === 'rain' || eff === 'storm') {
        for (let i = 0; i < nRain; i++) {
          state.parts.drops.push({
            x: Math.random() * W, y: Math.random() * H,
            len: 10 + Math.random() * 14, v: 260 + Math.random() * 220,
            a: 0.16 + Math.random() * 0.28,
          });
        }
      }
      if (eff === 'snow') {
        for (let i = 0; i < nSnow; i++) {
          state.parts.flakes.push({
            x: Math.random() * W, y: Math.random() * H,
            r: 1.2 + Math.random() * 1.9, v: 18 + Math.random() * 26,
            a: 0.35 + Math.random() * 0.4, ph: Math.random() * 6.28, sw: 10 + Math.random() * 16,
          });
        }
      }
    }

    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineWidth = eff === 'storm' ? 1.5 : 1.25;
    if (eff === 'rain' || eff === 'storm') {
      for (const d of state.parts.drops) {
        d.y += d.v * dt;
        d.x -= d.v * dt * 0.22; // leichter Wind
        if (d.y > H + 12) { d.y = -12 - Math.random() * 20; d.x = Math.random() * W; }
        if (d.x < -10) d.x = W + 10;
        ctx.strokeStyle = `rgba(175,205,255,${(d.a * 0.55).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - d.len * 0.18, d.y + d.len);
        ctx.stroke();
      }
      // Regen liegt hinter Kacheln und Ring: dort ausschneiden (Positionen alle 0,5 s neu lesen)
      if (!state.maskAt || ts - state.maskAt > 500) {
        state.maskAt = ts;
        const wr = this._$('.wrap');
        const r0 = wr ? wr.getBoundingClientRect() : null;
        state.mask = [];
        if (r0 && r0.width) {
          const sc = r0.width / Math.max(1, wr.clientWidth);
          this.shadowRoot.querySelectorAll('.node, .hub').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.width < 4 || r.height < 4) return;
            const rad = el.classList.contains('hub') ? Math.min(r.width, r.height) / 2 / sc : 22;
            state.mask.push([(r.left - r0.left) / sc, (r.top - r0.top) / sc, r.width / sc, r.height / sc, rad]);
          });
        }
      }
      if (state.mask && state.mask.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = '#000';
        for (const m of state.mask) {
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(m[0], m[1], m[2], m[3], m[4]); else ctx.rect(m[0], m[1], m[2], m[3]);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    if (eff === 'snow') {
      for (const fl of state.parts.flakes) {
        fl.y += fl.v * dt;
        fl.ph += dt * 0.7;
        const x = fl.x + Math.sin(fl.ph) * fl.sw;
        if (fl.y > H + 6) { fl.y = -6; fl.x = Math.random() * W; }
        ctx.fillStyle = `rgba(235,242,255,${fl.a})`;
        ctx.beginPath();
        ctx.arc(x, fl.y, fl.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (eff === 'storm') {
      // dezente Blitze: alle paar Sekunden ein kurzes Aufhellen
      const now = ts / 1000;
      if (!state.nextFlash || now > state.nextFlash) {
        state.nextFlash = now + 4 + Math.random() * 7;
        const flEl = this._$('.sky-flash');
        if (flEl) {
          flEl.style.opacity = '0.5';
          setTimeout(() => { flEl.style.opacity = '0'; }, 80);
          setTimeout(() => { flEl.style.opacity = '0.22'; }, 200);
          setTimeout(() => { flEl.style.opacity = '0'; }, 300);
        }
      }
    }
  }

  /** Umschalten Vollansicht <-> Kompakt (Knopf neben dem Vollbild-Symbol). */
  toggleView() {
    try { localStorage.setItem('zo_view', this.classList.contains('cmp') ? 'flow' : 'ring'); } catch (e) { /* egal */ }
    this._layout();
  }

  /** Ansicht Normal/Kompakt (Ring) fuer kleine Bildschirme: Auswahl im Footer, wird im Browser gemerkt (zo_view). Auch per ?ansicht=ring|flow. */
  _viewMode() {
    let pref = '';
    try {
      if (!this._viewQDone) {   // Adress-Zusatz nur einmal beim Laden auswerten, sonst ueberstimmt er den Knopf
        this._viewQDone = true;
        const q = new URLSearchParams(location.search).get('ansicht');
        if (q === 'ring' || q === 'flow') localStorage.setItem('zo_view', q);
        else if (q === 'auto') localStorage.removeItem('zo_view');
      }
      pref = localStorage.getItem('zo_view') || '';
    } catch (e) { /* egal */ }
    // Quer/hochkant mit Spielraum: beim Scrollen blendet der Browser die Adressleiste aus, die Hoehe aendert sich
    // und ein fast quadratisches Fenster (z. B. aufgeklapptes Fold) wuerde sonst dauernd umspringen.
    const w = window.innerWidth, h = window.innerHeight;
    if (this._land === undefined) this._land = w >= h;
    else if (w > h * 1.15) this._land = true;
    else if (h > w * 1.15) this._land = false;
    const land = this._land;
    const on = pref === 'ring';
    this.classList.toggle('cmp', on);
    this.classList.toggle('cmp-p', on && !land);
    try { document.documentElement.classList.toggle('cmp-v', on); } catch (e) { /* egal */ }
    this._moveBar(on);
    if (on !== this._cmpPrev) { this._cmpPrev = on; requestAnimationFrame(() => { this._fitFill(); this._layout(); }); }
    const vb = this.querySelector('#viewBtn');
    if (vb) { vb.classList.toggle('on', on); vb.setAttribute('aria-pressed', on ? 'true' : 'false'); vb.title = on ? 'Ansicht: Kompakt (Tippen: Vollansicht)' : 'Ansicht: Vollansicht (Tippen: Kompakt)'; }
    return on;
  }

  /** Kompakt: Status/Build/Update/Konfigurator aus der Kopfzeile in den Footer; oben bleibt nur das Vollbild-Symbol. */
  _moveBar(on) {
    const bar = this.querySelector('[slot="appbar"]');
    if (!bar) return;
    let foot = this._footBar;
    if (!foot) {
      foot = this._footBar = document.createElement('div');
      foot.slot = 'foot';
      foot.className = 'sub';
      foot.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center';
      this.appendChild(foot);
    }
    const kiosk = bar.querySelector('#viewBtn') || bar.querySelector('#kioskBtn');
    const items = ['#verline', '#buildline', '#updBtn', 'a[href="/setup.html"]'].map((q) => this.querySelector(q)).filter(Boolean);
    if (on) {
      for (const el of items) if (el.parentNode !== foot) foot.appendChild(el);
    } else {
      for (const el of items) {
        if (el.parentNode === bar) continue;
        // urspruengliche Reihenfolge: Status, Build, Update, Vollbild, Konfigurator
        if (el.matches('a[href="/setup.html"]')) bar.appendChild(el);
        else bar.insertBefore(el, kiosk);
      }
    }
  }

  _layout() {
    if (!this._built) return;
    this._viewMode();
    const stage = this._$('.stage');
    const hub = this._$('.hub');
    if (!stage || !hub) return;
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height) return;
    {
      // Verbraucher-Kacheln: ab 2 Kacheln nebeneinander füllen sie die Breite; eine einzelne bleibt normal breit.
      // Kompaktansicht: alle Kacheln füllen immer die Breite (auf schmalen Bildschirmen eine je Reihe).
      const lt = this._$$('.node.load');
      if (lt.length) {
        const cmp = this.classList.contains('cmp');
        for (const t of lt) t.style.flex = cmp ? '1 1 200px' : '1 1 214px';
        if (!cmp) {
          const tops = lt.map((t) => Math.round(t.getBoundingClientRect().top));
          lt.forEach((t, i) => { if (tops.filter((y) => Math.abs(y - tops[i]) <= 4).length < 2) t.style.flex = '0 0 214px'; });
        }
      }
    }
    const hr = hub.getBoundingClientRect();
    const cx = hr.left + hr.width / 2 - sr.left;
    const cy = hr.top + hr.height / 2 - sr.top;
    const R = hr.width * 0.465; // Ring-Radius (wie im Original)

    this._wxResize();
    const svg = this._$('svg.links');
    svg.setAttribute('viewBox', `0 0 ${Math.round(sr.width)} ${Math.round(sr.height)}`);

    for (const g of this._$$('g.link')) {
      const k = g.dataset.l;
      const el = this._$(`.node[data-k="${k}"]`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const top = r.top - sr.top, bottom = r.bottom - sr.top, left = r.left - sr.left, right = r.right - sr.left;
      const ncx = (left + right) / 2, ncy = (top + bottom) / 2;
      // Linie schließt seitlich an (nie hinter anderen Kacheln) — wie im Original
      let ax, ay, tx, ty;
      if (ncx < cx) { ax = right; ay = ncy; tx = 1; ty = 0; }
      else { ax = left; ay = ncy; tx = -1; ty = 0; }
      const ang = Math.atan2(ay - cy, ax - cx);
      const bx = cx + Math.cos(ang) * R;
      const by = cy + Math.sin(ang) * R;
      const kk = Math.hypot(ax - bx, ay - by) * 0.45;
      const d =
        `M${ax.toFixed(1)},${ay.toFixed(1)} ` +
        `C${(ax + tx * kk).toFixed(1)},${(ay + ty * kk).toFixed(1)} ` +
        `${(bx + Math.cos(ang) * kk).toFixed(1)},${(by + Math.sin(ang) * kk).toFixed(1)} ` +
        `${bx.toFixed(1)},${by.toFixed(1)}`;
      for (const p of g.querySelectorAll('path')) p.setAttribute('d', d);
    }
  }

  // ---- Detail-Fenster -------------------------------------------------------

  /** Abschnitt "Gerät abfragen" im Geräte-Popup: Knopf, darunter (nach Klick) Laufzeit, Firmware und Fehlerzustand. */
  _devInfoHtml(i, d) {
    if (d.connection === 'mqtt' || d.connection === 'cloud') return '';   // die Abfrage geht nur lokal per HTTP
    const NAMES = { MASTER: 'Hauptsteuerung', AC: 'Wechselrichter', MPPT: 'Solarregler', ESP32: 'WLAN-Modul' };
    const nice = (n) => (NAMES[n] ? NAMES[n] + ' (' + n + ')' : /^BMS/.test(n) ? 'Akku-Steuerung (' + n + ')' : n);
    const up = (s) => { const dd = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60); return (dd ? dd + ' d ' : '') + h + ' h ' + m + ' min'; };
    const r = this._devInfo && this._devInfo[i];
    let h = '<div class="det-sub">Gerätedaten</div>';
    h += `<button class="dev-b" data-act="dev-info" data-i="${i}" title="Liest direkt am Gerät, schreibt nichts">${r && r.busy ? 'frage ab …' : r && r.data ? '↻ erneut abfragen' : 'Laufzeit und Firmware abfragen'}</button>`;
    if (r && r.error) h += '<div class="ctl-hint ctl-note">⚠ ' + escHtml(r.error) + '</div>';
    if (r && r.data) {
      const x = r.data;
      if (x.uptimeS !== undefined && x.uptimeS !== null) h += this._row('Läuft seit', up(x.uptimeS));
      if (x.errorCount !== undefined && x.errorCount !== null) h += this._row('Fehlerzustand', x.errorCount === 0 ? 'keine Fehler' : x.errorCount + ' Fehler');
      else if (x.deviceError) h += this._row('Fehlerzustand', x.deviceError);
      if ((x.modules || []).length) {
        h += '<div class="det-sub">Firmware</div>';
        for (const m of x.modules) h += this._row(nice(m.name), m.version);
      }
      h += '<div class="ctl-hint">Abgefragt um ' + new Date(x.at).toLocaleTimeString('de-DE') + '.</div>';
    }
    return h;
  }

  _row(label, value) {
    return `<div class="det-row"><span>${escHtml(label)}</span><b>${escHtml(value)}</b></div>`;
  }

  async _ctlClick(btn) {
    const act = btn.dataset.act || '';
    const i = Number(btn.dataset.i);
    const d = (this._st?.devices || [])[i];
    if (!d) return;
    const msg = this._$('dialog.det .ctl-msg');
    const showErr = (t) => { if (msg) { msg.textContent = t; msg.hidden = false; } };
    const post = async (url, payload) => {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j && j.error ? j.error : 'Fehler ' + r.status);
      return j;
    };
    if (act === 'dev-info') {
      this._devInfo = this._devInfo || {};
      this._devInfo[i] = Object.assign({}, this._devInfo[i], { busy: true, error: '' });
      this._openDetail('bat' + i);
      try {
        const r = await fetch('/api/device/info?index=' + i);
        const j = r.status === 404 && !(await r.clone().json().catch(() => null)) ? null : await r.json().catch(() => null);
        if (!j) this._devInfo[i] = { error: 'Diese Abfrage gibt es in dieser Edition nicht.' };
        else if (!j.ok) this._devInfo[i] = { error: j.error || 'Keine Antwort vom Gerät.' };
        else this._devInfo[i] = { data: j };
      } catch (e) {
        this._devInfo[i] = { error: 'Abfrage fehlgeschlagen: ' + (e && e.message ? e.message : String(e)) };
      }
      this._openDetail('bat' + i);
      return;
    }
    btn.disabled = true;
    try {
      if (act === 'ctl-participate') {
        // data-v = neuer gewünschter Zustand (konsistent zu ctl-discharge/ctl-reverse):
        // '0' = nicht teilnehmen (rausnehmen), '1' = teilnehmen.
        const off = btn.dataset.v === '0'; // Rausnehmen?
        if (off && !btn.dataset.confirm) {
          // Zwei-Klick-Bestätigung (kein Browser-Dialog – confirm() ist im Shadow-DOM unzuverlässig):
          btn.dataset.confirm = '1';
          btn.textContent = '⚠ Sicher? Nochmal klicken zum Rausnehmen';
          btn.classList.remove('on'); btn.classList.add('off');
          btn.disabled = false;
          clearTimeout(btn._confirmT);
          btn._confirmT = setTimeout(() => { delete btn.dataset.confirm; btn.textContent = '● Nimmt an der Steuerung teil'; btn.classList.add('on'); btn.classList.remove('off'); }, 4000);
          return;
        }
        clearTimeout(btn._confirmT); delete btn.dataset.confirm;
        await post('/api/device/control', { index: i, participates: btn.dataset.v === '1' });
      } else if (act === 'ctl-discharge' || act === 'ctl-reverse') {
        const field = act === 'ctl-discharge' ? 'dischargeAllowed' : 'reverse';
        await post('/api/device/control', { index: i, [field]: btn.dataset.v === '1' });
      } else if (act === 'ctl-manual-start') {
        const inp = this._$('dialog.det .ctl-w');
        const w = Math.round(Number(inp && inp.value));
        if (!(w >= 50)) { showErr('Bitte Ladeleistung ab 50 W eingeben.'); btn.disabled = false; return; }
        if (w > Math.round(d.maxInputPower)) { showErr('Höchstens ' + Math.round(d.maxInputPower) + ' W.'); btn.disabled = false; return; }
        try { localStorage.setItem('zoManualW_' + d.id, String(w)); } catch (e) { /* egal */ }
        await post('/api/device/manual', { index: i, action: 'start', inputLimit: w });
      } else if (act === 'ctl-manual-stop') {
        await post('/api/device/manual', { index: i, action: 'stop' });
      } else if (act === 'ctl-manual-dstart') {
        const inp = this._$('dialog.det .ctl-wd'); // Entlade-Watt-Feld
        const w = Math.round(Number(inp && inp.value));
        if (!(w >= 50)) { showErr('Bitte Entladeleistung ab 50 W eingeben.'); btn.disabled = false; return; }
        if (w > Math.round(d.maxOutput)) { showErr('Höchstens ' + Math.round(d.maxOutput) + ' W.'); btn.disabled = false; return; }
        try { localStorage.setItem('zoManualDrop_' + d.id, String(w)); } catch (e) { /* egal */ }
        await post('/api/device/manual', { index: i, action: 'discharge', dischargeW: w });
      } else if (act === 'ctl-manual-dstop') {
        await post('/api/device/manual', { index: i, action: 'discharge-stop' });
      } else {
        btn.disabled = false;
        return;
      }
      try {
        const rs = await fetch('/api/state');
        if (rs.ok) this.setState(await rs.json());
      } catch (e) { /* naechster Tick liefert den Stand */ }
      this._openDetail('bat' + i);
    } catch (e) {
      btn.disabled = false;
      showErr('Fehler: ' + (e && e.message ? e.message : String(e)));
    }
  }

  // ---- minSoc-Schieberegler: erst nach 10 s unverändertem Wert übernehmen ----
  _socStop() {
    if (this._socTimer) { clearInterval(this._socTimer); this._socTimer = null; }
  }

  _socSlide(inp) {
    const i = Number(inp.dataset.i);
    let val = Math.round(Number(inp.value) / 5) * 5;
    if (Number(inp.value) !== val) inp.value = String(val);
    const wrap = inp.closest('.ctl-soc');
    const vb = wrap ? wrap.querySelector('.ctl-soc-v') : null;
    if (vb) vb.textContent = val + ' %';
    const hint = this._$('dialog.det .ctl-soc-hint');
    this._socStop();
    let remain = 5;
    const paint = () => {
      if (hint) hint.textContent = `minSoc ${val} % — wird in ${remain} s übernommen (Wert muss 5 s stehen bleiben) …`;
    };
    paint();
    this._socTimer = setInterval(async () => {
      remain -= 1;
      if (remain > 0) { paint(); return; }
      this._socStop();
      await this._socCommit(i, val);
    }, 1000);
  }

  async _socCommit(i, val) {
    const hint = this._$('dialog.det .ctl-soc-hint');
    try {
      const r = await fetch('/api/device/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index: i, minSoc: val }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j && j.error ? j.error : 'Fehler ' + r.status);
      try { const rs = await fetch('/api/state'); if (rs.ok) this.setState(await rs.json()); } catch (e) { /* nächster Tick */ }
      this._openDetail('bat' + i);
      const h2 = this._$('dialog.det .ctl-soc-hint');
      if (h2) h2.textContent = `minSoc ${val} % übernommen.`;
    } catch (e) {
      if (hint) hint.textContent = 'Fehler: ' + (e && e.message ? e.message : String(e));
    }
  }

  
  // ---- Sollwert (Netz)-Schieberegler: 10er-Schritte bis ±100, 50er bis ±500 ----
  _spStep(val) {
    const a = Math.abs(val);
    const step = a <= 100 ? 10 : 50;
    const r = Math.round(val / step) * step;
    return Math.max(-500, Math.min(500, r));
  }

  _spStop() {
    if (this._spTimer) { clearInterval(this._spTimer); this._spTimer = null; }
  }

  _spSlide(inp) {
    const raw = Math.round(Number(inp.value));
    const val = this._spStep(raw);
    if (raw !== val) inp.value = String(val);
    const wrap = inp.closest('.ctl-soc');
    const vb = wrap ? wrap.querySelector('.ctl-soc-v') : null;
    if (vb) vb.textContent = (val > 0 ? '+ ' : '') + val + ' W';
    const hint = this._$('dialog.det .ctl-soc-hint');
    this._spStop();
    let remain = 5;
    const paint = () => { if (hint) hint.textContent = `Sollwert ${val} W — wird in ${remain} s übernommen (Wert muss 5 s stehen bleiben) …`; };
    paint();
    this._spTimer = setInterval(async () => {
      remain -= 1;
      if (remain > 0) { paint(); return; }
      this._spStop();
      await this._spCommit(val);
    }, 1000);
  }

  async _spCommit(val) {
    const hint = this._$('dialog.det .ctl-soc-hint');
    try {
      const r = await fetch('/api/regulation/setpoint', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setpoint: val }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j && j.error ? j.error : 'Fehler ' + r.status);
      try { const rs = await fetch('/api/state'); if (rs.ok) this.setState(await rs.json()); } catch (e) { /* nächster Tick */ }
      const h2 = this._$('dialog.det .ctl-soc-hint');
      if (h2) h2.textContent = `Sollwert ${j.setpoint ?? val} W übernommen.`;
    } catch (e) {
      if (hint) hint.textContent = 'Fehler: ' + (e && e.message ? e.message : String(e));
    }
  }

  _openDetail(k) {
    const st = this._st;
    if (!st) return;
    const dlg = this._$('dialog.det');
    if (!dlg) return;
    const title = this._$('.det-t');
    const body = this._$('.det-b');
    const devices = st.devices || [];
    const pv = Number(st.totals?.pv) || 0;
    const grid = st.grid?.online ? Number(st.grid.power) || 0 : 0;
    const dis = Number(st.totals?.discharge) || 0;
    const chg = Number(st.totals?.charge) || 0;
    const imp = Math.max(0, grid);
    const exp = Math.max(0, -grid);
    const invSolarSum = devices.reduce((a, d) => a + (flowIsInv(d) ? flowInvSolar(d) : 0), 0);
    const home = Math.max(0, (pv - invSolarSum) + imp + dis - exp - chg - flowExclW(st));
    const t = st.today || null;
    const fc = st.forecast || null;
    const W = (v) => (v === null || v === undefined ? '—' : Math.round(v) + ' W');

    const dateDE = (iso) => {
      if (!iso) return null;
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
    };
    let cVar = '--ov';
    if (k === 'pv') cVar = '--pv';
    else if (k === 'grid') cVar = grid >= 0 ? '--imp' : '--exp';
    else if (k === 'hub') cVar = '--home';
    else if (k.startsWith('load')) cVar = '--load';
    else if (k.startsWith('bat')) {
      const bd = devices[Number(k.slice(3))] || {};
      const bc = Number(bd.outputPackPower) || 0;
      const bdis = Number(bd.outputHomePower) || 0;
      cVar = bdis - bc < -20 ? '--chg' : bdis - bc > 20 ? '--dis' : '--bat';
    }
    dlg.style.setProperty('--c', `var(${cVar})`);

    const gridOffText = (v) => (v === 0 ? 'Ein — dauerhaft eingeschaltet' : v === 1 ? 'Öko — schaltet bei Leerlauf selbst ab' : v === 2 ? 'Aus — Steckdose stromlos' : '—');
    const socLimitText = (v) => (v === 1 ? 'voll — Laden gesperrt' : v === 2 ? 'leer — Entladen gesperrt' : v === 0 ? 'normal' : '—');
    const gridRevText = (v) => (v === 1 ? 'erlaubt (Einspeisung ins Netz möglich)' : v === 2 ? 'gesperrt (keine Einspeisung)' : v === 0 ? 'Standard' : '—');
    const acText = (v) => (v === 2 ? 'gibt Leistung ab' : v === 1 ? 'Standby / laden' : '—');

    let html = '';
    if (k === 'pv') {
      title.textContent = 'Solar';
      html += this._row('Erzeugung jetzt', W(pv));
      html += this._row('Solar heute', t ? fmtKwh(t.pv_kwh) + ' kWh' : '—');
      html += this._row('Prognose heute', fc && fc.today_kwh !== null && fc.today_kwh !== undefined ? fmtKwh(fc.today_kwh) + ' kWh' : '—');
      html += this._row('Prognose morgen', fc && fc.tomorrow_kwh !== null && fc.tomorrow_kwh !== undefined ? fmtKwh(fc.tomorrow_kwh) + ' kWh' : '—');
      html += this._row('Geräte erreichbar', `${st.totals?.available ?? 0} von ${st.totals?.count ?? 0}`);
      if (st.weather && st.weather.label) {
        const wtemp = st.weather.temperature !== null && st.weather.temperature !== undefined ? `, ${Math.round(st.weather.temperature)} °C` : '';
        html += this._row('Wetter', `${st.weather.label}${wtemp}`);
      }
      if (devices.length) {
        html += '<div class="det-sub">Eingang je Gerät</div>';
        for (const d of devices) {
          if (!d.available) { html += this._row(d.label, 'offline'); continue; }
          const own = Number(d.solarPower) || 0;
          const off = Math.max(0, -(Number(d.gridOffPower) || 0));
          let val = W(own + off);
          if (off > 0) val += ` (davon ${W(off)} Off-Grid)`;
          html += this._row(d.label, val);
        }
      }
    } else if (k === 'grid') {
      title.textContent = 'Netz';
      if (!st.grid?.online) {
        html += this._row('Status', 'Zähler nicht erreichbar');
      } else {
        html += this._row('Leistung jetzt', Math.round(grid) + ' W ' + (grid >= 0 ? '(Bezug)' : '(Einspeisung)'));
      }
      html += this._row('Bezug heute', t ? fmtKwh(t.grid_import_kwh) + ' kWh' : '—');
      html += this._row('Einspeisung heute', t ? fmtKwh(t.grid_export_kwh) + ' kWh' : '—');
      const sp = Math.round(Number(st.setpoint ?? 0));
      html += `<div class="ctl-soc">
        <span class="ctl-soc-l">Sollwert</span>
        <input class="ctl-soc-r ctl-soc-sp" type="range" min="-500" max="500" value="${sp}" step="10" aria-label="Sollwert in Watt">
        <b class="ctl-soc-v ctl-soc-sp-v">${sp} W</b>
      </div>`;
      html += '<div class="ctl-hint ctl-soc-hint">Sollwert −500…500 W · 10er-Schritte bis ±100, danach 50er · wird übernommen, wenn der Wert 5 s lang steht</div>';
    } else if (k === 'hub') {
      title.textContent = 'Haus';
      html += this._row('Verbrauch jetzt', W(home));
      html += this._row('Haus heute', t ? fmtKwh(t.home_kwh) + ' kWh' : '—');
      const aut = home > 0 ? (1 - imp / home) * 100 : null;
      const self = pv > 0 ? (1 - exp / pv) * 100 : null;
      html += this._row('Autarkie (jetzt)', aut === null ? '—' : fmtPct(aut));
      html += this._row('Eigenverbrauch (jetzt)', self === null ? '—' : fmtPct(self));
      html += '<div class="det-sub">Woher der Strom gerade kommt</div>';
      html += this._row('Solar', W(pv));
      html += this._row('Batterie', W(dis));
      html += this._row('Netz', W(imp));
    } else if (k.startsWith('load')) {
      const l = (st.loads || [])[Number(k.slice(4))];
      if (!l) { dlg.close(); return; }
      title.textContent = l.label;
      const isSrc = l.kind === 'solar' || l.kind === 'battery';
      const st2 = !l.available ? 'nicht erreichbar' : l.kind === 'solar' ? (l.running ? 'erzeugt' : 'keine Erzeugung') : l.kind === 'battery' ? (l.running ? (l.powerW > 0 ? 'lädt' : 'entlädt') : 'ruht') : l.running ? (l.icon === 'car' ? 'lädt' : 'läuft') : l.on ? 'an, ohne Last' : 'aus';
      html += this._row('Zustand', st2);
      html += this._row(l.kind === 'battery' ? (l.powerW > 0 ? 'Ladeleistung jetzt' : 'Entladeleistung jetzt') : l.kind === 'solar' ? 'Erzeugung jetzt' : 'Leistung jetzt', l.available ? W(Math.abs(l.powerW)) : '—');
      if (l.voltage !== null && l.voltage !== undefined && l.available) html += this._row('Spannung', Math.round(l.voltage) + ' V');
      if (l.currentA !== null && l.currentA !== undefined && l.available) html += this._row('Strom', String(Math.round(l.currentA * 10) / 10).replace('.', ',') + ' A');
      const sess = l.mode === 'sessions';
      if (l.kind === 'solar') {
        html += this._row('Erzeugt heute', fmtKwh(l.todayKwh) + ' kWh');
        html += this._row('Spitze heute', W(l.peakTodayW));
      } else if (l.kind === 'battery') {
        html += this._row('Geladen heute', fmtKwh(l.todayKwh) + ' kWh');
        html += this._row('Entladen heute', fmtKwh(l.todayKwh2) + ' kWh');
      } else if (!sess) {
        html += this._row('Energie heute', fmtKwh(l.todayKwh) + ' kWh');
        html += this._row('Spitze heute', W(l.peakTodayW));
      }
      if (l.totalKwh !== null && l.totalKwh !== undefined) html += this._row('Zählerstand gesamt', fmtKwh(l.totalKwh) + ' kWh');
      if (l.tempC !== null && l.tempC !== undefined && l.available) html += this._row('Temperatur Gerät', Math.round(l.tempC) + ' °C');
      if (!isSrc) html += this._row('Im Hausverbrauch', l.includeInHouse === false ? 'nicht mitgezählt' : 'mitgezählt');
      else html += this._row('Bilanz', l.kind === 'solar' ? 'zählt zu Solar und Hausverbrauch' : 'zählt zu Laden/Entladen und Hausverbrauch');
      if (l.session) html += this._row(sess ? 'Laufender Ladevorgang' : 'Laufender Vorgang', fmtKwh(l.session.kwh) + ' kWh seit ' + new Date(l.session.start * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }));
      if (sess) {
        const ls = l.lastSession;
        const f3 = (v) => (Math.round(Number(v) * 1000) / 1000).toFixed(3).replace('.', ',');
        const ft = (ts) => new Date(ts * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        if (ls && ls.end) {
          const m = Math.max(0, Math.round((ls.end - ls.start) / 60));
          html += '<div class="det-sub">Letzter Ladevorgang</div>';
          html += this._row('Energie', f3(ls.kwh) + ' kWh');
          html += this._row('Start', ft(ls.start));
          html += this._row('Ende', ft(ls.end));
          html += this._row('Dauer', Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min');
          html += this._row('Spitze', W(ls.peakW));
        }
        html += '<div class="det-sub">Ladevorgänge</div><div class="load-sum"><div class="ctl-hint">lädt …</div></div>';
      }
      if (!l.available && l.error) html += '<div class="ctl-hint ctl-note">⚠ ' + escHtml(l.error) + '</div>';
      if (!isSrc) html += '<div class="det-sub">Letzte Vorgänge</div><div class="load-sess"><div class="ctl-hint">lädt …</div></div>';
    } else if (k.startsWith('bat')) {
      const i = Number(k.slice(3));
      const d = devices[i];
      if (!d) { dlg.close(); return; }
      const inv = flowIsInv(d);
      title.textContent = d.label;
      const p = Number(d.acPower ?? d.zenPower) || 0;
      const powerTxt = !d.available ? 'offline' : p > 20 ? Math.round(p) + ' W — entlädt' : p < -20 ? Math.abs(Math.round(p)) + ' W — lädt' : 'keine Leistung';
      if (ICON_CONN[d.connection]) {
        const cn = d.connection;
        html += this._row('Anbindung', CONN_TXT[cn]);
        if (cn === 'cloud') html += '<div class="ctl-hint">Läuft über die Zendure-Cloud: braucht Internet, die Reaktion ist langsamer als lokal.</div>';
        if (cn === 'cloud' && st.cloud && (st.cloud.notInCloud || []).includes(d.label)) html += '<div class="ctl-hint ctl-note">⚠ Die Zendure-Cloud führt dieses Gerät als offline – es ist nicht mit der Cloud verbunden (nur lokal oder Internetzugang des Geräts gesperrt).</div>';
      }
      if (!inv) html += this._row('Ladestand', !d.available ? 'offline' : (d.soc === null || d.soc === undefined) ? '–' : d.soc + ' %');
      {
        const rs = (d.rssi === null || d.rssi === undefined) ? null : Number(d.rssi);
        const q = rs === null ? '—' : rs >= -55 ? 'sehr gut' : rs >= -67 ? 'gut' : rs >= -75 ? 'okay' : rs >= -85 ? 'schwach' : 'schlecht';
        html += this._row('WLAN-Signal', rs === null ? '—' : Math.round(rs) + ' dBm (' + q + ')');
      }
      html += this._row('Leistung', powerTxt);
      if (d.outputHomePower !== null && d.outputHomePower !== undefined) {
        html += this._row('Hausabgabe (Gerät gemeldet)', W(d.outputHomePower));
      }
      if (d.calibActive) html += '<div class="det-warn">🔧 Kalibrierung läuft — lädt mit bis zu ' + Math.round(d.maxInputPower || 2400) + ' W auf 100 %. Die Regelung pausiert für dieses Gerät so lange.</div>';
      html += this._row('Vorgabe der Regelung', W(d.target));
      html += this._row('Solar-Eingang', d.solarPower === null || d.solarPower === undefined ? '—' : W(d.solarPower));
      if (!inv) {
        const cap = Number(d.capacityKwh) || 0;
        const avail = cap > 0 ? Math.max(0, ((d.soc - (d.minSoc ?? 0)) / 100) * cap) : null;
        html += this._row('Verfügbar bis minSoc', avail === null ? '—' : fmtKwh(avail) + ' kWh');
        html += this._row('Akku-Größe', cap > 0 ? fmtKwh(cap) + ' kWh' : '—');
        html += this._row('Ladegrenzen', `${d.minSoc} % min · ${d.maxSoc} % max`);
      }
      html += this._row('Max. Leistung', `${Math.round(d.maxOutput)} W entladen · ${Math.round(d.maxInputPower)} W laden`);
      html += '<div class="det-sub">Zustand</div>';
      if (!inv) html += this._row('Ladestatus-Grenze', socLimitText(d.socLimit));
      html += this._row('Einspeisung ins Netz', gridRevText(d.gridReverse));
      html += this._row('Betriebsart', acText(d.acMode));
      const og = d.gridOffMode !== null && d.gridOffMode !== undefined ? d.gridOffMode : d.gridOffModeConfig;
      html += this._row('Off-Grid-Steckdose', gridOffText(og));
      if (d.gridOffPower !== null && d.gridOffPower !== undefined) {
        const ogp = Number(d.gridOffPower) || 0;
        html += this._row('Off-Grid-Leistung', ogp < 0 ? `${W(Math.abs(ogp))} (Einspeisung → zählt als Solar)` : W(ogp));
      }
      if (!inv) html += this._row('Zuletzt voll geladen', dateDE(d.lastFull) || 'noch nicht erfasst');

      // ---- Steuerung: Schalter + manuelles Laden (wie im Vorbild-Dashboard) ----
      // Bei Geraeten ohne Akku (reiner WR) entfaellt die Akku-Steuerung komplett.
      if (!inv) {
      const da = d.dischargeAllowed !== false;
      const rv = d.reverse !== false;
      const lim = Number(d.inputLimit) || 0;
      const manual = d.manualActive === true || (!da && !rv && lim > 0);
      const part = d.participates !== false;
      html += '<div class="det-sub">Steuerung</div>';
      html += `<div class="ctl">
        <button class="ctl-b ${part ? 'on' : 'off'}" data-act="ctl-participate" data-i="${i}" data-v="${part ? '0' : '1'}">${part ? '● Nimmt an der Steuerung teil' : '○ Aus der Steuerung genommen (nur Anzeige)'}</button>
      </div>`;
      if (!part) html += '<div class="ctl-hint">Gerät nimmt nicht an der Steuerung teil: wird ausgelesen und angezeigt, die Regelung schreibt nichts. Laden, Entladen und minSoc stellst du hier von Hand ein – minSoc wird dabei direkt ans Gerät geschrieben.</div>';
      html += `<div class="ctl-soc">
        <span class="ctl-soc-l">minSoc</span>
        <input class="ctl-soc-r" type="range" min="5" max="80" step="5" value="${d.minSoc}" data-i="${i}" aria-label="minSoc in Prozent">
        <b class="ctl-soc-v">${d.minSoc} %</b>
      </div>`;
      html += '<div class="ctl-hint ctl-soc-hint">Schieberegler 5–80 % in 5er-Schritten – der Wert wird erst übernommen, wenn er 5 s lang unverändert steht.</div>';
      html += `<div class="ctl">
        <button class="ctl-b ${da ? 'on' : 'off'}" data-act="ctl-discharge" data-i="${i}" data-v="${da ? '0' : '1'}">${da ? '● Entladen erlaubt' : '○ Entladen gesperrt'}</button>
        <button class="ctl-b ${rv ? 'on' : 'off'}" data-act="ctl-reverse" data-i="${i}" data-v="${rv ? '0' : '1'}">${rv ? '● Netzladen erlaubt' : '○ Netzladen gesperrt'}</button>
      </div>`;
      // Manuelles Laden und Entladen sind gegenseitig exklusiv: ist eines aktiv,
      // wird nur dessen „beenden“ angeboten, das andere nicht.
      const mdw = Number(d.manualDischargeW) || 0;
      if (manual && !mdw) {
        html += `<div class="ctl-row"><button class="ctl-b act" data-act="ctl-manual-stop" data-i="${i}">■ Manuelles Laden beenden</button></div>`;
        html += `<div class="ctl-hint">Manuelles Laden aktiv mit ${lim} W – das Gerät ist aus der Regelung genommen.</div>`;
      } else if (!mdw) {
        let defW = Math.min(800, Math.round(d.maxInputPower));
        try { const sv = Number(localStorage.getItem('zoManualW_' + d.id)); if (sv >= 50) defW = Math.min(Math.round(d.maxInputPower), sv); } catch (e) { /* egal */ }
        html += `<div class="ctl-row"><input class="ctl-w" type="number" min="50" max="${Math.round(d.maxInputPower)}" step="50" value="${defW}" inputmode="numeric" aria-label="Ladeleistung in Watt"><button class="ctl-b act" data-act="ctl-manual-start" data-i="${i}">▶ Manuelles Laden starten</button></div>`;
        html += `<div class="ctl-hint">Schaltet Entladen und Netzladen aus und lädt mit der gewählten Leistung aus dem Netz; die Regelung pausiert für dieses Gerät. Zeitplan-Fenster (gesperrt/Laden) überstimmen die Schalter.</div>`;
      }
      // ---- Manuelles Entladen (feste Abgabe, exklusiv zum manuellen Laden) ----
      if (mdw > 0) {
        html += `<div class="ctl-row"><button class="ctl-b act" data-act="ctl-manual-dstop" data-i="${i}">■ Manuelles Entladen beenden</button></div>`;
        html += `<div class="ctl-hint">Manuelles Entladen aktiv mit ${mdw} W – das Gerät ist aus der Regelung genommen.</div>`;
      } else if (!manual) {
        let defD = Math.min(800, Math.round(d.maxOutput));
        try { const sv = Number(localStorage.getItem('zoManualDrop_' + d.id)); if (sv >= 50) defD = Math.min(Math.round(d.maxOutput), sv); } catch (e) { /* egal */ }
        html += `<div class="ctl-row"><input class="ctl-w ctl-wd" type="number" min="50" max="${Math.round(d.maxOutput)}" step="50" value="${defD}" inputmode="numeric" aria-label="Entladeleistung in Watt"><button class="ctl-b act" data-act="ctl-manual-dstart" data-i="${i}">▶ Manuelles Entladen starten</button></div>`;
        html += `<div class="ctl-hint">Entlädt mit der gewählten Leistung aus dem Akku; die Regelung pausiert für dieses Gerät.</div>`;
      }
      }
      if (d.manualNote && !(d.manualActive === true || (Number(d.manualDischargeW) || 0) > 0)) html += `<div class="ctl-hint ctl-note">ℹ ${escHtml(d.manualNote)}</div>`;
      html += '<div class="ctl-msg" hidden></div>';

      if (d.packs && d.packs.length) {
        html += '<div class="det-sub">Akkupacks</div><table class="packs"><tr><th>Pack</th><th>Ladestand</th><th>min V</th><th>max V</th><th>Temp.</th></tr>';
        for (const pk of d.packs) {
          html += `<tr><td>${escHtml(pk.sn || '—')}</td><td>${pk.soc ?? '—'}${pk.soc !== null && pk.soc !== undefined ? ' %' : ''}</td><td>${pk.minVolt ?? '—'}</td><td>${pk.maxVolt ?? '—'}</td><td>${pk.temp ?? '—'}${pk.temp !== null && pk.temp !== undefined ? ' °C' : ''}</td></tr>`;
        }
        html += '</table>';
      }
      html += this._devInfoHtml(i, d);
    } else {
      return;
    }

    if (k === 'pv' || k === 'grid' || k === 'hub' || k.startsWith('bat') || k.startsWith('load')) {
      const lbl = k.startsWith('load') ? 'Leistung heute' : k === 'grid' ? 'Netzleistung heute (Bezug + / Einspeisung −)' : k === 'pv' ? 'Solarleistung heute' : k === 'hub' ? 'Hausverbrauch heute' : 'Batterieleistung heute';
      html += `<div class="det-sub">${lbl}</div><svg class="dchart" viewBox="0 0 470 130" preserveAspectRatio="none"></svg>`;
    }

    this._detailK = k;
    body.innerHTML = html;
    if (!dlg.open) dlg.showModal();
    this._detailSigV = this._detailSig(k);
    void this._loadDetailChart(k);
    this._startDetailRefresh();
  }

  // Steuerungsrelevante Werte des geöffneten Geräts: ändern sie sich (auch von außen), wird das Popup sofort aufgefrischt
  _detailSig(k) {
    if (k && k.startsWith('load')) { const l = (this._st?.loads || [])[Number(k.slice(4))]; return l ? JSON.stringify([l.available, l.on, l.running, Math.round(l.powerW / 10), l.todayKwh, l.session && l.session.kwh, l.lastSession && l.lastSession.start]) : ''; }
    if (!k || !k.startsWith('bat')) return '';
    const d = (this._st?.devices || [])[Number(k.slice(3))];
    if (!d) return '';
    return JSON.stringify([d.available, d.participates, d.dischargeAllowed, d.reverse, d.inputLimit, d.manualActive, d.manualDischargeW, d.minSoc, d.maxSoc, d.calibActive, d.cellProtected, d.batteryless, d.manualNote, d.connection, ((this._st && this._st.cloud && this._st.cloud.notInCloud) || []).includes(d.label)]);
  }

  _syncDetail() {
    const dlg = this._$('dialog.det');
    const k = this._detailK;
    if (!dlg || !dlg.open || !k) return;
    if (this._detailSig(k) === this._detailSigV) return;
    if (this._socTimer || this._spTimer) return;                       // Schieberegler wartet auf Übernahme
    const active = this.shadowRoot && this.shadowRoot.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;   // gerade wird getippt
    if (this._$('dialog.det [data-confirm]')) return;                 // Bestätigungsabfrage offen
    this._openDetail(k);
  }

  // Detailfenster offen halten und alle 30 s auffrischen (Charts + Werte)
  _startDetailRefresh() {
    this._stopDetailRefresh();
    this._detailTimer = setInterval(() => this._refreshDetail(), 30000);
  }

  _stopDetailRefresh() {
    if (this._detailTimer) {
      clearInterval(this._detailTimer);
      this._detailTimer = null;
    }
  }

  _refreshDetail() {
    const dlg = this._$('dialog.det');
    const k = this._detailK;
    if (!dlg || !dlg.open || !k) { this._stopDetailRefresh(); return; }
    if (this._socTimer) { void this._loadDetailChart(k); return; }
    const active = this.shadowRoot && this.shadowRoot.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      void this._loadDetailChart(k); // nicht neu aufbauen, während getippt wird
      return;
    }
    this._openDetail(k);
  }

  _fillSessions(list, summary) {
    const sm = this._$('.load-sum');
    if (sm) {
      const row = (lbl, x) => this._row(lbl, x && x.count ? x.count + (x.count === 1 ? ' Vorgang' : ' Vorgänge') + ' · Ø ' + fmtKwh(x.avg_kwh) + ' kWh · zusammen ' + fmtKwh(x.total_kwh) + ' kWh' : 'keine');
      sm.innerHTML = summary ? row('Letzte 30 Tage', summary.d30) + row('Gesamt seit Aufzeichnung', summary.all) : '<div class="ctl-hint">keine Daten</div>';
    }
    const el = this._$('.load-sess');
    if (!el) return;
    if (!list.length) { el.innerHTML = '<div class="ctl-hint">Noch keine Vorgänge aufgezeichnet.</div>'; return; }
    const fd = (ts) => new Date(ts * 1000).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const dur = (a, b) => { const m = Math.max(0, Math.round(((b || a) - a) / 60)); return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; };
    el.innerHTML = '<table class="packs"><tr><th>Start</th><th>Dauer</th><th>Energie</th><th>Spitze</th></tr>' + list.map((x) =>
      `<tr><td>${fd(x.start)}</td><td>${x.end ? dur(x.start, x.end) : 'läuft'}</td><td>${fmtKwh(x.kwh)} kWh</td><td>${Math.round(x.peak_w)} W</td></tr>`).join('') + '</table>';
  }

  async _loadDetailChart(kind) {
    const svg = this._$('svg.dchart');
    if (!svg) return;
    const now = Math.floor(Date.now() / 1000);
    const d0 = new Date();
    d0.setHours(0, 0, 0, 0);
    const from = Math.floor(d0.getTime() / 1000);
    const W = 470, H = 130, padL = 34, padR = 8, padT = 10, padB = 18;
    let bs;
    const mb = /^bat(\d+)$/.exec(kind || '');
    const devIdx = mb ? Number(mb[1]) : null;
    const ml = /^load(\d+)$/.exec(kind || '');
    try {
      if (ml) {
        const L = (this._st?.loads || [])[Number(ml[1])];
        if (!L) return;
        const r = await fetch(`/api/loads/history?id=${encodeURIComponent(L.id)}&from=${from}&to=${now}&bucket=300`);
        const j = await r.json();
        bs = j.buckets || [];
        this._fillSessions(j.sessions || [], j.summary || null);
      } else {
      let url = `/api/stats?from=${from}&to=${now}&bucket=300`;
      if (devIdx !== null) url += `&dev=${devIdx}`;
      const r = await fetch(url);
      const j = await r.json();
      bs = j.buckets || [];
      // ältere Backends ohne dev-Parameter: auf Gesamtwerte zurückfallen
      if (!bs.length && devIdx !== null) {
        const r2 = await fetch(`/api/stats?from=${from}&to=${now}&bucket=300`);
        const j2 = await r2.json();
        bs = j2.buckets || [];
      }
      }
    } catch (e) {
      return;
    }
    if (!bs.length) {
      svg.innerHTML = '<text x="8" y="22" fill="#8b98a8" font-size="11">noch keine Daten für heute</text>';
      return;
    }
    let series = [];
    if (ml) series = [{ vals: bs.map((b) => Number(b.w) || 0), color: '#a78bfa', area: true }];
    else if (kind === 'grid') series = [{ vals: bs.map((b) => b.grid), color: '#ff5c7a', zero: true }];
    else if (kind === 'pv') series = [{ vals: bs.map((b) => b.pv), color: '#f6c453', area: true }];
    else if (kind === 'hub') series = [{ vals: bs.map((b) => b.home), color: '#22d3ee', area: true }];
    else if (devIdx !== null) {
      // Batterie eines Geräts: Entladen positiv, Laden negativ
      series = [
        { vals: bs.map((b) => Number(b.dis) || 0), color: '#ff5c7a' },
        { vals: bs.map((b) => -(Number(b.chg) || 0)), color: '#34d399' },
      ];
    }
    else {
      // Batterie: Entladen positiv, Laden negativ (wie im Fluss)
      series = [
        { vals: bs.map((b) => Number(b.dis) || 0), color: '#ff5c7a' },
        { vals: bs.map((b) => -(Number(b.chg) || 0)), color: '#34d399' },
      ];
    }
    const all = series.flatMap((s) => s.vals);
    const dataMax = Math.max(1, ...all);
    const dataMin = Math.min(0, ...all);
    const niceStep = (raw) => {
      const e = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, raw))));
      const f = raw / e;
      return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e;
    };
    let step, top, bot;
    if (dataMin < 0) {
      step = niceStep((dataMax - dataMin) / 4);
      top = Math.ceil(dataMax / step) * step;
      bot = Math.floor(dataMin / step) * step;
    } else {
      step = niceStep(dataMax / 4);
      top = Math.ceil(dataMax / step) * step;
      bot = 0;
    }
    const y = (v) => H - padB - ((v - bot) / (top - bot || 1)) * (H - padT - padB);
    const x = (i) => padL + (i / Math.max(1, bs.length - 1)) * (W - padL - padR);
    let out = '';
    // Y-Skala + Gitterlinien
    for (let v = bot; v <= top + 1e-6; v += step) {
      const yy = y(v);
      const isTop = Math.abs(v - top) < 1e-6;
      const isZero = Math.abs(v) < 1e-6;
      out += `<line x1="${padL}" x2="${W - padR}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="rgba(255,255,255,${isZero || isTop ? '.18' : '.06'})" stroke-width="1"/>`;
      const lbl = (step < 1 ? v.toFixed(1) : String(Math.round(v))) + (isTop ? ' W' : '');
      out += `<text x="${padL - 4}" y="${(yy + 3).toFixed(1)}" fill="#8b98a8" font-size="9" text-anchor="end">${lbl}</text>`;
    }
    for (const s of series) {
      const pts = s.vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      if (s.area) {
        const areaPts = `${x(0).toFixed(1)},${y(0).toFixed(1)} ${pts} ${x(bs.length - 1).toFixed(1)},${y(0).toFixed(1)}`;
        out += `<polygon points="${areaPts}" fill="${s.color}" opacity="0.12"/>`;
      }
      out += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round"/>`;
    }
    // Nulllinie blau über den Linien (wenn die Skala ins Negative geht)
    if (bot < 0) {
      const yy0 = y(0).toFixed(1);
      out += `<line x1="${padL}" x2="${W - padR}" y1="${yy0}" y2="${yy0}" stroke="#3b82f6" stroke-width="1.5"/>`;
    }
    // Zeit-Labels (Start, Mitte, Ende)
    const fmt = (ts) => new Date(ts * 1000).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    out += `<text x="${padL}" y="${H - 3}" fill="#8b98a8" font-size="9">${fmt(bs[0].ts)}</text>`;
    if (bs.length > 2) {
      const mid = Math.floor((bs.length - 1) / 2);
      out += `<text x="${x(mid).toFixed(1)}" y="${H - 3}" fill="#8b98a8" font-size="9" text-anchor="middle">${fmt(bs[mid].ts)}</text>`;
    }
    out += `<text x="${W - padR}" y="${H - 3}" fill="#8b98a8" font-size="9" text-anchor="end">${fmt(bs[bs.length - 1].ts)}</text>`;
    if (kind.startsWith('bat')) {
      out += `<text x="${W - padR}" y="9" font-size="8.5" text-anchor="end"><tspan fill="#ff5c7a">● Entladen</tspan><tspan fill="#34d399">  ● Laden</tspan></text>`;
    }
    svg.innerHTML = out;
  }

  static get observedAttributes() {
    return ['fill'];
  }
  attributeChangedCallback() {
    this._fitFill();
    this._layout();
  }

  /**
   * Füllmodus (Fokus-Modus) — wie das Original-Flow-Dash: Inhalt auf die volle Box einpassen.
   * Der Inhalt wird auf Breite bw/s gesetzt und mit scale(s) dargestellt: s so wählen, dass
   * die Höhe genau in die Box passt (auch vergrößern auf großen Displays), Breite bleibt voll.
   */
  _fitFill() {
    const wrap = this._$('.wrap');
    const content = this._$('.content');
    if (!content) return;
    content.style.transform = '';
    content.style.marginLeft = '';
    if (!this.hasAttribute('fill') || !wrap) {
      content.style.width = '';
      return;
    }
    const bw = wrap.clientWidth;
    const bh = wrap.clientHeight;
    if (!bw || !bh) return;
    content.style.width = '100%';
    const natH = content.offsetHeight;
    if (!natH) return;
    const clampS = (v) => Math.min(3, Math.max(0.45, v));
    let s = clampS(bh / natH);
    for (let i = 0; i < 6; i++) {
      content.style.width = bw / s + 'px';
      const h = content.offsetHeight;
      if (!h) break;
      const ns = clampS(bh / h);
      if (Math.abs(ns - s) < 0.004) {
        s = ns;
        break;
      }
      s = ns;
    }
    content.style.width = bw / s + 'px';
    const h = content.offsetHeight;
    if (h && h * s > bh + 0.5) s = bh / h;
    content.style.transform = `scale(${s})`;
    this._fitS = s;
    const vw = content.offsetWidth * s;
    if (vw < bw - 1) content.style.marginLeft = Math.max(0, (bw - vw) / 2) + 'px';
    // Aendert sich die Inhaltshoehe spaeter (Kachelzeilen kommen/gehen), neu einpassen
    if (this._roC && this._roCEl !== content) {
      try { this._roC.disconnect(); } catch (e) { /* egal */ }
      this._roC.observe(content); this._roCEl = content;
    }
  }

  connectedCallback() {
    this._ro = new ResizeObserver(() => {
      this._fitFill();
      this._layout();
    });
    this._ro.observe(this);
    this._roC = new ResizeObserver(() => {
      if (this._refitRaf || !this.hasAttribute('fill')) return;
      this._refitRaf = requestAnimationFrame(() => {
        this._refitRaf = 0;
        const wrap = this._$('.wrap'), content = this._$('.content');
        if (!wrap || !content || !this._fitS) return;
        if (Math.abs(content.offsetHeight * this._fitS - wrap.clientHeight) > 3) { this._fitFill(); this._layout(); }
      });
    });
    this._win = () => {
      this._fitFill();
      this._layout();
    };
    window.addEventListener('resize', this._win);
    if (this.hasAttribute('fill')) this._fitFill();
  }
  disconnectedCallback() {
    if (this._wxRaf) cancelAnimationFrame(this._wxRaf);
    this._wxRaf = 0;
    this._stopDetailRefresh();
    if (this._ro) this._ro.disconnect();
    if (this._roC) this._roC.disconnect();
    window.removeEventListener('resize', this._win);
  }
}

if (!customElements.get('zo-flow')) customElements.define('zo-flow', ZoFlow);

// Device identification from the first frame of a TCP stream.
// BSTPL-17IS: "BSTPL$<type>,<Vehicle ID>,..." where Vehicle ID is the IMEI or up to 20 alphanumerics.
// AIS-140:    "$AIS140,<vendor>,<firmware>,<packet>,<alert>,<sequence>,<IMEI>,...*XX".
const PATTERNS = [
  { protocol: 'BSTPL', pattern: /BSTPL\$\d{1,2},([A-Za-z0-9]{1,20}),/ },
  { protocol: 'AIS140', pattern: /\$AIS140,(?:[^,*$#\r\n]*,){5}(\d{15})[,*]/ }
];

export const DEVICE_ID_PATTERN = /^[A-Z0-9]{1,20}$/;

export function normalizeDeviceId(value) {
  if (typeof value !== 'string') return null;
  const id = value.trim().toUpperCase();
  return DEVICE_ID_PATTERN.test(id) ? id : null;
}

// Returns { deviceId, protocol } for the earliest complete device ID in the text, or null.
export function extractDevice(text) {
  let best = null;
  for (const { protocol, pattern } of PATTERNS) {
    const match = pattern.exec(text);
    if (match && (!best || match.index < best.match.index)) best = { match, protocol };
  }
  return best ? { deviceId: best.match[1].toUpperCase(), protocol: best.protocol } : null;
}

export const extractDeviceId = text => extractDevice(text)?.deviceId ?? null;

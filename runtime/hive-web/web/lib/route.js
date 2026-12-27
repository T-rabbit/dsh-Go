// In-app navigation changes the hash, including when the original URL is a deep link.
export function parseRoute({ hash, pathname } = globalThis.location) {
  const path = hash?.slice(1) || pathname || '/';
  const [name, ...parts] = path.split('/').filter(Boolean);
  if (parts.length) {
    try {
      if (name === 'room') return { name, id: decodeURIComponent(parts[0]) };
      if (name === 'session') return { name, key: decodeURIComponent(parts.join('/')) };
    } catch { /* Malformed percent escapes should leave the home page usable. */ }
  }
  return { name: 'hive' };
}

export function routeHash(name, value) {
  return name === 'room' || name === 'session' ? '#/' + name + '/' + encodeURIComponent(value) : '#/hive';
}

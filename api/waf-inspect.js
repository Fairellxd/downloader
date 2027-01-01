const MAX_INPUT_LENGTH = 20000;

const RULES = [
  { name: 'XSS', score: 95, severity: 'CRITICAL', re: /<\s*script\b|<\s*\/\s*script\s*>|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|\bon\w+\s*=|<\s*(?:iframe|object|embed)\b/i },
  { name: 'SQL Injection', score: 95, severity: 'CRITICAL', re: /(?:\bunion\s+(?:all\s+)?select\b|\bselect\b.{1,120}\bfrom\b|\binsert\s+into\b|\bupdate\b.{1,120}\bset\b|\bdelete\s+from\b|\bdrop\s+(?:table|database)\b|(?:'|")\s*(?:or|and)\s+\d+\s*=\s*\d+)/i },
  { name: 'Path Traversal', score: 85, severity: 'HIGH', re: /(?:\.\.\/|\.\.\\|%2e%2e|%252e%252e)/i },
  { name: 'Command Injection', score: 95, severity: 'CRITICAL', re: /(?:\$\([^)]{1,160}\)|;\s*(?:curl|wget|powershell|bash|sh)\b)/i },
  { name: 'Template Injection', score: 90, severity: 'CRITICAL', re: /(?:\$\{[^}]{1,160}\}|\{\{[^}]{1,160}\}\})/i }
];

function decodeCandidates(value) {
  const candidates = [value];
  try { candidates.push(decodeURIComponent(value)); } catch {}
  const compact = value.trim();
  if (compact.length >= 8 && compact.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    try {
      const decoded = Buffer.from(compact, 'base64').toString('utf8');
      if (decoded && !decoded.includes('\uFFFD')) candidates.push(decoded);
    } catch {}
  }
  return candidates;
}

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ blocked: false, error: 'Method not allowed' });
  }

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin) {
    try {
      if (new URL(origin).host !== host) return res.status(403).json({ blocked: true, detection: 'Invalid Origin', score: 90, severity: 'HIGH' });
    } catch {
      return res.status(403).json({ blocked: true, detection: 'Invalid Origin', score: 90, severity: 'HIGH' });
    }
  }

  const value = req.body?.input;
  if (typeof value !== 'string') return res.status(400).json({ blocked: false, error: 'Invalid input' });
  if (value.length > MAX_INPUT_LENGTH) return res.status(413).json({ blocked: true, detection: 'Input Too Large', score: 75, severity: 'HIGH' });

  for (const candidate of decodeCandidates(value)) {
    for (const rule of RULES) {
      if (rule.re.test(candidate)) {
        // Never log or return the submitted payload.
        return res.status(403).json({ blocked: true, detection: rule.name, score: rule.score, severity: rule.severity });
      }
    }
  }

  return res.status(200).json({ blocked: false, checked: true });
}

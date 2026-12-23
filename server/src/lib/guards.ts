/**
 * Detects data the guide says must never reach VE through the plugin:
 * government IDs, passwords and keys, payment card numbers and patient
 * information. Findings name the category only and never echo the value.
 */

export interface SensitiveFinding {
  category: "payment_card" | "government_id" | "credential" | "patient_information";
  message: string;
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const CHECKS: { category: SensitiveFinding["category"]; message: string; test: (t: string) => boolean }[] = [
  {
    category: "payment_card",
    message: "It looks like a payment card number.",
    test: (t) => {
      for (const m of t.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g)) {
        const digits = m[0].replace(/\D/g, "");
        if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return true;
      }
      return false;
    },
  },
  {
    category: "government_id",
    message: "It looks like a government ID number (such as a US SSN, UK National Insurance number, Aadhaar or PAN).",
    test: (t) =>
      /\b\d{3}-\d{2}-\d{4}\b/.test(t) || // US SSN
      /\b(?![DFIQUV])[A-CEGHJ-PR-TW-Z](?![DFIQUVO])[A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/i.test(t) || // UK NI number
      /(?<!\d[ -]?)[2-9]\d{3} ?\d{4} ?\d{4}(?![ -]?\d)/.test(t) || // Aadhaar: exactly 12 digits, not part of a longer number
      /\b[A-Z]{5}\d{4}[A-Z]\b/.test(t), // Indian PAN
  },
  {
    category: "credential",
    message: "It looks like a password, API key or access token.",
    test: (t) =>
      /\b(password|passwd|pwd|passcode|api[ _-]?key|secret[ _-]?key|access[ _-]?token|login details)\b\s*(is|[:=])\s*\S+/i.test(t) ||
      /\b(sk|pk)[-_](live|test)[-_][A-Za-z0-9]{8,}/.test(t) ||
      /\bAKIA[0-9A-Z]{16}\b/.test(t),
  },
  {
    category: "patient_information",
    message: "It looks like patient information (a name, record number or date of birth tied to a patient).",
    test: (t) =>
      /\b(patient(?:'s)? (?:name|id)|mrn|medical record (?:number|no\.?))\s*[:#]\s*\S+/i.test(t) ||
      /\b(d\.?o\.?b\.?|date of birth)\s*[:\-]?\s*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/i.test(t),
  },
];

export function findSensitive(...texts: (string | undefined)[]): SensitiveFinding[] {
  const joined = texts.filter(Boolean).join("\n");
  return CHECKS.filter((c) => c.test(joined)).map(({ category, message }) => ({ category, message }));
}

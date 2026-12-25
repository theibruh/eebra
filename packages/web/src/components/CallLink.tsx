// A phone number you can tap to ring. Numbers are typed freely, so one that doesn't read as a single
// number (a note, or two numbers in one box) shows as plain words instead of ringing the wrong person.
function telHref(typed: string): string | null {
  const dialled = typed.replace(/[\s().-]/g, "");
  return /^\+?\d{6,15}$/.test(dialled) ? `tel:${dialled}` : null;
}

export function CallLink({ phone, name, className }: { phone: string; name: string; className?: string }) {
  const href = telHref(phone);
  if (!href) return <span>{phone}</span>;
  return (
    <a href={href} className={className ?? "callLink"} aria-label={`Call ${name} on ${phone}`}>
      {phone}
    </a>
  );
}

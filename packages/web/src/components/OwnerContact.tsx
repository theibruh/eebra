import "./owner-contact.css";

interface OwnerContactProps {
  ownerEmail: string | null | undefined;
  // What the owner needs to do, for example "to set opening hours"
  task: string;
}

// Reads "Ask the owner (name@example.com) to set opening hours", with the email opening the mail app
export function OwnerContact({ ownerEmail, task }: OwnerContactProps) {
  if (!ownerEmail) {
    return <>Ask the owner {task}</>;
  }
  return (
    <>
      Ask the owner (
      <a className="ownerContactLink" href={`mailto:${ownerEmail}`}>
        {ownerEmail}
      </a>
      ) {task}
    </>
  );
}

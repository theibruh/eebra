import { useState } from "react";
import "./password-field.css";

interface PasswordFieldProps {
  fieldId: string;
  labelText: string;
  value: string;
  onValueChange: (nextValue: string) => void;
  autoComplete: "current-password" | "new-password";
  placeholder: string;
  minLength?: number;
  hintText?: string;
}

export function PasswordField({
  fieldId,
  labelText,
  value,
  onValueChange,
  autoComplete,
  placeholder,
  minLength,
  hintText,
}: PasswordFieldProps) {
  const [revealed, setRevealed] = useState(false);

  return (
    <div>
      <label className="fieldLabel" htmlFor={fieldId}>
        {labelText}
      </label>
      <div className="passwordWrap">
        <input
          id={fieldId}
          className="textField passwordInput"
          type={revealed ? "text" : "password"}
          autoComplete={autoComplete}
          placeholder={placeholder}
          minLength={minLength}
          required
          value={value}
          onChange={(evt) => onValueChange(evt.target.value)}
        />
        <button
          type="button"
          className="revealToggle"
          onClick={() => setRevealed((flag) => !flag)}
          aria-label={revealed ? "Hide password" : "Show password"}
          aria-pressed={revealed}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M1.5 10s3-5.5 8.5-5.5S18.5 10 18.5 10s-3 5.5-8.5 5.5S1.5 10 1.5 10z" />
            <circle cx="10" cy="10" r="2.5" />
            {revealed && <path d="M3 3l14 14" />}
          </svg>
        </button>
      </div>
      {hintText && <p className="fieldHint">{hintText}</p>}
    </div>
  );
}
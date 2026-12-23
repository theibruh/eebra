interface FormFieldProps {
  fieldId: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  inputType?: "text" | "date" | "time" | "number" | "email" | "tel";
  maxLength?: number;
  hint?: string;
  autoFocus?: boolean;
  min?: string | number;
  max?: string | number;
  step?: string | number;
}

export function FormField(props: FormFieldProps) {
  return (
    <div>
      <label className="fieldLabel" htmlFor={props.fieldId}>
        {props.label}
      </label>
      <input
        id={props.fieldId}
        className="textField"
        type={props.inputType ?? "text"}
        value={props.value}
        maxLength={props.maxLength}
        autoFocus={props.autoFocus}
        min={props.min}
        max={props.max}
        step={props.step}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint && <p className="fieldHint">{props.hint}</p>}
    </div>
  );
}

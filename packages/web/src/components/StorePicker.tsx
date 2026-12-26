import type { StoreView } from "../api-client";
import "./store-picker.css";

interface StorePickerProps {
  fieldId: string;
  stores: StoreView[];
  value: string;
  onChange: (nextStoreId: string) => void;
  // While something is saving for this store, so its answer never lands on another one
  disabled?: boolean;
}

export function StorePicker({ fieldId, stores, value, onChange, disabled = false }: StorePickerProps) {
  return (
    <div className="storePicker">
      <label className="fieldLabel" htmlFor={fieldId}>
        Store
      </label>
      <select
        id={fieldId}
        className="textField pickerSelect"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {stores.map((option) => (
          <option key={option.storeId} value={option.storeId}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}
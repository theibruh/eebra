import type { StoreView } from "../api-client";
import "./store-picker.css";

interface StorePickerProps {
  fieldId: string;
  stores: StoreView[];
  value: string;
  onChange: (nextStoreId: string) => void;
}

export function StorePicker({ fieldId, stores, value, onChange }: StorePickerProps) {
  return (
    <div className="storePicker">
      <label className="fieldLabel" htmlFor={fieldId}>
        Store
      </label>
      <select
        id={fieldId}
        className="textField storePickerSelect"
        value={value}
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
import { AutoComplete } from "antd";
import { useId, useState } from "react";

import { useCageStrains } from "../../../api/cages";

const strainDictionarySpecies = new Set(["mouse", "guinea_pig", "rabbit"]);

export function CageStrainInput({
  species,
  value,
  disabled,
  placeholder,
  onChange,
}: {
  species: string;
  value: string;
  disabled: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [wantsOptions, setWantsOptions] = useState(false);
  const matches = useCageStrains(strainDictionarySpecies.has(species) ? species : "", disabled ? null : query);
  const canonical = query && query === value.trim() && matches?.item !== value ? matches?.item : undefined;
  const names = new Set(matches?.items);
  if (matches?.item) names.add(matches.item);
  const options = Array.from(names, (name) => ({ value: name }));

  function closeSuggestions() {
    setQuery(null);
    setWantsOptions(false);
  }

  return (
    <label htmlFor={id}>
      品系
      <AutoComplete<string>
        id={id}
        aria-label="品系"
        aria-describedby={canonical ? `${id}-standard` : undefined}
        disabled={disabled}
        placeholder={placeholder}
        value={value}
        options={options}
        open={!disabled && wantsOptions && options.length > 0}
        defaultActiveFirstOption={false}
        showSearch={{ filterOption: false }}
        style={{ width: "100%" }}
        onFocus={() => {
          setQuery("");
          setWantsOptions(true);
        }}
        onOpenChange={(open) => {
          setWantsOptions(open);
          if (open && query === null) setQuery("");
        }}
        onChange={(next) => {
          onChange(next);
          setQuery(next.trim());
          setWantsOptions(true);
        }}
        onSelect={(next) => {
          onChange(next);
          closeSuggestions();
        }}
        onBlur={() => {
          if (canonical && !disabled) onChange(canonical);
          closeSuggestions();
        }}
      />
      {canonical ? (
        <small id={`${id}-standard`} role="status">
          标准品系 {canonical}
        </small>
      ) : null}
    </label>
  );
}

import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { tx } from "../i18n/progress";
import { type PlaceIndex, type PlacePick, MIN_QUERY, pickFor, searchPlaces } from "../lib/places";
import { loadPlaces, loadedPlaces } from "../lib/placesIndex";

export interface PlaceInputProps {
  id: string;
  name: string;
  value: string;
  placeholder: string;
  readOnly: boolean;
  invalid: boolean;
  describedBy: string | undefined;
  /** The person typed: any earlier pick no longer stands for the text. */
  onText(text: string): void;
  /** The person chose a suggestion. */
  onPick(pick: PlacePick): void;
}

/**
 * A place field with suggestions, as the ARIA "combobox with list autocomplete" pattern: the focus stays in the input,
 * the arrow keys move through the options (`aria-activedescendant`), Enter takes the active one, Escape closes.
 * The list of places is read the first time the field gets the focus; until then, and if it cannot be read, the field is
 * a plain text field.
 */
export default function PlaceCombobox({ id, name, value, placeholder, readOnly, invalid, describedBy, onText, onPick }: PlaceInputProps) {
  const listId = useId();
  const [index, setIndex] = useState<PlaceIndex | null>(loadedPlaces);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const options = useMemo(() => (open && index ? searchPlaces(index, value) : []), [open, index, value]);
  const shown = open && options.length > 0;
  const optionId = (i: number) => `${name}-option-${i}`;

  const choose = (i: number) => {
    const s = options[i];
    if (!s) return;
    onPick(pickFor(s));
    setOpen(false);
    setActive(-1);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) {
        if (e.key === "ArrowDown" && value.trim().length >= MIN_QUERY) setOpen(true);
        return;
      }
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a < 0 ? (step > 0 ? 0 : options.length - 1) : (a + step + options.length) % options.length));
    } else if (e.key === "Enter" && shown && active >= 0) {
      e.preventDefault();
      choose(active);
    } else if (e.key === "Escape" && shown) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setActive(-1);
    }
  };

  const status = !open || !index || value.trim().length < MIN_QUERY ? "" : options.length > 0 ? tx("suggest.count", { count: options.length }) : tx("suggest.none");

  return (
    <div className="combo">
      <input
        id={id}
        className="input"
        type="text"
        name={name}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={shown && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        maxLength={200}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        onFocus={() => {
          if (index) return;
          loadPlaces().then(
            (loaded) => mounted.current && setIndex(loaded),
            () => undefined, // no list: the field stays a plain text field
          );
        }}
        onChange={(e) => {
          onText(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setOpen(false);
          setActive(-1);
        }}
      />
      <ul id={listId} className="suggest" role="listbox" aria-label={tx("suggest.label")} hidden={!shown}>
        {options.map((s, i) => (
          <li
            key={s.label}
            id={optionId(i)}
            role="option"
            aria-selected={i === active}
            className={i === active ? "suggest__option is-active" : "suggest__option"}
            // mousedown would blur the input before the click lands: keep the focus where it is.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => active !== i && setActive(i)}
            onClick={() => choose(i)}
          >
            {s.label}
          </li>
        ))}
      </ul>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </div>
    </div>
  );
}

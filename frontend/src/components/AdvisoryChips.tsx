import type { RouteOption } from "../api/types";
import { t, tp } from "../i18n";
import { type Chip, type ChipKind, routeChips, visibleChips } from "../lib/advisories";
import { EyeIcon, ExternalIcon, SnowflakeIcon, WindIcon } from "./icons2";
import { InfoIcon, TriangleAlertIcon } from "./icons";

const ICON: Record<ChipKind, typeof WindIcon> = {
  nws: TriangleAlertIcon,
  ice: SnowflakeIcon,
  gusts: WindIcon,
  visibility: EyeIcon,
  snow: SnowflakeIcon,
  road: InfoIcon,
};

/** One chip. An NWS chip with a link is a link (the forecast office's text); the others are plain text. */
export function ChipView({ chip }: { chip: Chip }) {
  const Icon = ICON[chip.kind];
  const body = (
    <>
      <Icon size={14} />
      <span className="adv-chip__text">{chip.text}</span>
      <span className="sr-only">. {chip.detail}</span>
      {chip.url ? <ExternalIcon size={12} /> : null}
    </>
  );
  const cls = `adv-chip adv-chip--${chip.kind}`;
  return chip.url ? (
    <a className={cls} href={chip.url} target="_blank" rel="noopener noreferrer" title={chip.detail}>
      {body}
      <span className="sr-only"> ({t("nws.openText")})</span>
    </a>
  ) : (
    <span className={cls} title={chip.detail}>
      {body}
    </span>
  );
}

interface Props {
  route: Pick<RouteOption, "id" | "advisories" | "nws_alerts" | "departure_utc">;
  zone: string;
  /** Show at most this many chips and say how many were left out (the card keeps it to four). */
  max?: number;
}

/** The advisories of a route as a list of chips: NWS first, then ice and gusts by position. Nothing when there are none. */
export function AdvisoryChips({ route, zone, max }: Props) {
  const chips = routeChips(route, zone);
  if (chips.length === 0) return null;
  const shown = visibleChips(chips, max);
  const hidden = chips.length - shown.length;
  return (
    <ul className="adv-chips" aria-label={t("adv.group", { id: route.id })}>
      {shown.map((c) => (
        <li key={c.id}>
          <ChipView chip={c} />
        </li>
      ))}
      {hidden > 0 ? (
        <li>
          <span className="adv-chip adv-chip--more" aria-hidden="true">+{hidden}</span>
          <span className="sr-only">{tp("adv.count", hidden)}</span>
        </li>
      ) : null}
    </ul>
  );
}

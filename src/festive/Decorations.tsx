import { useEffect, useMemo, useRef } from 'react';
import { Cabin, City, Definitions, Garland, Snowman, Tree, Trim } from './Artwork';
import type { Winter } from './Festive';
import type { Season } from './preferences';
import { dailySnowman, startSnow } from './snow';
import './Decorations.css';

type Props = Winter & {
  place: 'tree' | 'sidebar' | 'sky' | 'today';
  season: Season;
  name?: string;
};

function SnowmanButton({ snowman }: Pick<Winter, 'snowman'>) {
  return (
    <button
      ref={snowman}
      className="festive-man"
      type="button"
      title="Click to burst it"
      data-readonly-allow="1"
    >
      <Snowman />
      <span className="festive-count">
        <b>Your snowman</b>
        <span data-caught="">Move the mouse to catch snow</span>
      </span>
    </button>
  );
}

function Sky({ account, date, choices: { snow }, season, rail, snowman, narrow }: Props) {
  const sky = useRef<HTMLCanvasElement>(null);
  const burst = useRef<SVGSVGElement>(null);
  const progress = useMemo(
    () => (snow === 'off' ? null : dailySnowman(account, date)),
    [account, date, snow],
  );
  useEffect(() => {
    if (snow !== 'off' && progress && sky.current && rail.current && snowman.current)
      return startSnow(sky.current, rail.current, snowman.current, progress, snow, burst.current);
  }, [progress, snow, season, rail, snowman, narrow]);
  return (
    <>
      <Definitions />
      <div className="festive-sky" data-season={season} aria-hidden="true">
        {snow !== 'off' && <canvas ref={sky} />}
      </div>
      {snow !== 'off' && narrow && <SnowmanButton snowman={snowman} />}
      {season === 'christmas' && (
        <div className="festive-lights">
          <Garland />
        </div>
      )}
      {season === 'quiet' && snow !== 'off' && <Trim />}
      {season === 'year' && snow !== 'off' && (
        <svg ref={burst} className="festive-burst" viewBox="-43 -43 86 86" aria-hidden="true">
          <use href="#winter-firework" />
        </svg>
      )}
    </>
  );
}

export default function Decorations(props: Props) {
  const { place, season, choices, name, date } = props;
  if (place === 'sky') return <Sky {...props} />;
  if (place === 'tree') return season === 'christmas' ? <Tree /> : null;
  if (place === 'sidebar')
    return choices.snow === 'off' ? null : (
      <>
        <canvas ref={props.rail} className="festive-rail" aria-hidden="true" />
        {!props.narrow && <SnowmanButton snowman={props.snowman} />}
      </>
    );
  if (season === 'quiet') return null;
  const first = name?.trim().split(/\s+/)[0];
  const who = first ? ', ' + first : '';
  const days = 32 - date.getDate();
  return (
    <>
      {season === 'christmas' ? (
        <>
          <span className="festive-wish">
            Season's greetings{who}. Wishing you a good end to the year.
          </span>
          <Cabin />
        </>
      ) : (
        <>
          <span className="festive-wish">
            {date.getMonth() === 0 ? (
              'Happy New Year' + who + '.'
            ) : (
              <>
                <b>{days}</b> {days === 1 ? 'day' : 'days'} to {date.getFullYear() + 1}
              </>
            )}
          </span>
          <City />
        </>
      )}
    </>
  );
}

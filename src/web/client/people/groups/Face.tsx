import { CanvasIcon } from './CanvasIcon.tsx'

// The example has illustrated faces. Real profiles use the initials from People.
const colors = [
  ['d8d1f6', 'f3bd99', '282638', '7562ac'],
  ['c3dcf4', 'b77855', '2d2427', '35567a'],
  ['b4dfd5', 'cc8d65', '302327', '165e60'],
  ['c6dbed', 'f5c6a0', '834839', '355779'],
  ['bed9e9', 'f7cba9', '262537', '435974'],
  ['bee5dd', 'd49471', '3a2622', '238078'],
  ['b1dfd0', '925b46', '29202a', '416969'],
]
export function Face({ p, size = 51 }: { p: { name: string; id: string; reference?: boolean }; size?: number }) {
  if (p.reference && p.id.startsWith('node:'))
    return (
      <span className="ref-icon" aria-hidden="true" style={{ width: size, height: size }}>
        <CanvasIcon n="map" s={size * 0.5} />
      </span>
    )
  const i = p.id.startsWith('example:') ? Number(p.id.slice(8)) : -1
  if (!colors[i])
    return (
      <span aria-hidden="true" className="initials" style={{ width: size, height: size, fontSize: size * 0.39 }}>
        {p.name
          .split(' ')
          .slice(0, 2)
          .map((c) => c[0])
          .join('')
          .toUpperCase()}
      </span>
    )
  const [bg, skin, hair, shirt] = colors[i].map((s) => '#' + s)
  const long = [0, 2, 4, 6].includes(i),
    glasses = [1, 4].includes(i),
    beard = [1, 5].includes(i)
  return (
    <svg width={size} height={size} viewBox="0 0 80 80" className="face" aria-hidden="true">
      <rect width="80" height="80" fill={bg} />
      <circle cx="49" cy="22" r="30" fill="white" opacity=".13" />
      <g fill={hair}>
        {long && <path d="M12 68Q11 48 17 27C22 -2 61 0 65 28L70 68Z" />}
        {i === 4 && <circle cx="48" cy="12" r="12" />}
        {[1, 6, 12].includes(i) &&
          [0, 1, 2, 3, 4, 5, 6].map((k) => (
            <circle key={k} cx={40 + 20 * Math.cos(k * 0.52)} cy={31 - 17 * Math.sin(k * 0.52)} r={i === 1 ? 6 : 13} />
          ))}
      </g>
      <path d="M5 83Q8 67 29 62L40 61L53 63Q70 66 76 83" fill={shirt} />
      <path d="M30 49L50 49L51 64Q41 76 29 63Z" fill={skin} />
      <path d="M29 54Q34 66 50 62V47Z" fill="#612e27" opacity=".25" />
      <g transform={'rotate(' + (i % 3 === 1 ? 5 : i % 3 === 2 ? -4 : -2) + ' 40 39)'}>
        <path d="M18 33C14 1 66 -3 62 34L60 40L21 41Z" fill={hair} />
        <g fill={skin}>
          <circle cx="20" cy="39" r="5" />
          <circle cx="60" cy="39" r="5" />
          <path d="M21 29C21 10 59 10 59 29L58 42C56 55 47 60 40 60S23 54 22 42Z" />
        </g>
        {beard && (
          <path
            d="M21 34Q25 46 30 47Q40 43 50 47Q56 44 59 34L58 48Q55 61 40 62Q25 61 22 48Z"
            opacity=".85"
            fill={hair}
          />
        )}
        <g fill={hair}>
          {long ? (
            <path
              d={
                i === 4
                  ? 'M18 38Q13 5 43 9Q68 10 61 38L55 26L48 29 46 24 43 30 25 30 21 38Z'
                  : 'M17 39Q12 6 41 8Q67 11 63 39Q53 32 46 20Q40 30 22 33L20 40Z'
              }
            />
          ) : (
            <path
              d={
                i === 1
                  ? 'M17 35Q12 7 36 10Q63 4 63 34L57 31 53 22 42 24 32 23 25 23 23 32Z'
                  : 'M20 36Q14 24 20 18L16 17 27 14Q38 3 53 12Q65 16 61 36L56 28 51 21Q42 30 25 28Z'
              }
            />
          )}
          <path d="M27 34q4-4 9-1l-1 1q-4-1-8 1Zm17-1q6-3 10 1v1q-5-2-10-1Z" />
          <ellipse cx="32" cy="39" rx="1.8" ry="2.2" />
          <ellipse cx="48.5" cy="39" rx="1.8" ry="2.2" />
        </g>
        {glasses && (
          <g stroke={hair} strokeWidth="1.8" fill="none">
            <rect x="23" y="34" rx="5" width="15" height="11" />
            <rect x="42" y="34" rx="5" width="15" height="11" />
            <path d="M38 37h4M20 35h3m34 0h3" />
          </g>
        )}
        <path
          d="M40 40l-1.6 5 3 .3"
          fill="none"
          opacity=".5"
          stroke="#793833"
          strokeLinecap="round"
          strokeWidth="1.4"
        />
        {i % 3 === 0 ? (
          <path d="M34 49Q40 51 46 49Q41 56 34 49Z" fill="#fffcf9" />
        ) : (
          <path
            d="M35 50q5 4 10-.5"
            fill="none"
            stroke={beard ? '#fbd4b9' : '#843b32'}
            strokeLinecap="round"
            strokeWidth="1.9"
          />
        )}
        {long && (
          <g fill="#fee098">
            <circle cx="19" cy="45" r="2.4" />
            <circle cx="61" cy="45" r="2.4" />
          </g>
        )}
      </g>
      {i % 3 === 0 && (
        <g fill="#ffffffdd">
          <path d="M29 60l11 8-8 6-7-10ZM51 60l-11 8 8 6 7-10Z" />
        </g>
      )}
    </svg>
  )
}

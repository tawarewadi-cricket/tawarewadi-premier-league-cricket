import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './supabaseClient'
import './App.css'

const navigation = ['Live Score', 'Teams', 'Matches', 'Points Table', 'Player Stats']
const ADMIN_SESSION_KEY = 'tpl_cricket_admin_token'
const ACTIVE_PAGE_KEY = 'tpl_cricket_active_page'
const ADMIN_LAST_ACTIVITY_KEY = 'tpl_cricket_admin_last_activity'
const ADMIN_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1000
const DELIVERY_COLUMNS = 'id, innings_id, sequence_no, over_number, ball_number, striker_id, non_striker_id, bowler_id, batter_runs, extras_type, extras_runs, total_runs, is_legal, wicket_type, dismissed_player_id, fielder_id'
const WICKET_TYPES = [
  'Bowled', 'Caught', 'LBW', 'Run Out', 'Stumped', 'Hit Wicket', 'Caught and Bowled',
  'Retired Hurt', 'Retired Out', 'Obstructing the Field', 'Hit the Ball Twice',
]

const adminButtonStyle = {
  padding: '10px 15px', border: 0, borderRadius: 8, background: '#172d50',
  color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer',
}
const dangerButtonStyle = { ...adminButtonStyle, background: '#b83232' }
const disabledButtonStyle = { opacity: 0.45, cursor: 'not-allowed' }
const scoreBoxStyle = {
  padding: 18, borderRadius: 18, color: '#fff',
  background: 'linear-gradient(135deg, #15455a 0%, #165e77 55%, #145268 100%)',
  border: '1px solid rgba(255, 255, 255, 0.12)',
  boxShadow: '0 14px 32px rgba(11, 22, 48, 0.35)',
}

const getTeamName = (teams, id) => teams.find((team) => team.id === id)?.team_name || 'Team'
const getOvers = (balls) => `${Math.floor(Number(balls || 0) / 6)}.${Number(balls || 0) % 6}`
const getPlayerName = (players, id) => players.find((player) => player.id === id)?.player_name || 'Unknown'
const statusClass = (status) => status.toLowerCase().replaceAll(' ', '-')
const byMatchNumber = (a, b) => Number(a.match_number || 0) - Number(b.match_number || 0)

const getMatchInnings = (innings, matchId) =>
  innings.filter((item) => item.match_id === matchId).sort((a, b) => a.innings_number - b.innings_number)

// Cricbuzz jaisa: c Fielder b Bowler, b Bowler, not out ...
const getDismissal = (delivery, players) => {
  const type = delivery.wicket_type
  if (!type) return 'not out'
  const bowler = getPlayerName(players, delivery.bowler_id)
  const fielder = delivery.fielder_id ? getPlayerName(players, delivery.fielder_id) : ''
  if (type === 'Bowled') return `b ${bowler}`
  if (type === 'Caught') return fielder ? `c ${fielder} b ${bowler}` : `c b ${bowler}`
  if (type === 'Caught and Bowled') return `c & b ${bowler}`
  if (type === 'LBW') return `lbw b ${bowler}`
  if (type === 'Stumped') return fielder ? `st ${fielder} b ${bowler}` : `st b ${bowler}`
  if (type === 'Run Out') return fielder ? `run out (${fielder})` : 'run out'
  if (type === 'Hit Wicket') return `hit wicket b ${bowler}`
  return type.toLowerCase()
}

// playoff match ka naam (Semi Final / Grand Final) dikhane ke liye
const getStageLabel = (match) =>
  /semi|final|qualifier|eliminator/i.test(match.match_title || '') ? match.match_title : match.stage || ''

// match jis din start hua wahi date
function getMatchDate(match, matchInnings, result) {
  const today = ['Live', 'Innings Break'].includes(match.status) ||
    (match.status === 'Upcoming' && match.toss_winner_team_id)
  const value = matchInnings[0]?.created_at || result?.completed_at ||
    (today ? new Date() : match.scheduled_at)
  return value
    ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : ''
}

const fetchDeliveries = async (inningsIds) => {
  const all = []
  for (;;) {
    const { data, error } = await supabase.from('cricket_deliveries').select(DELIVERY_COLUMNS)
      .in('innings_id', inningsIds).order('sequence_no').order('id').range(all.length, all.length + 999)
    if (error) return { data: null, error }
    all.push(...data)
    if (data.length < 1000) return { data: all, error: null }
  }
}

// rpc call: error par throw; failMessage diya ho to data.success === false par bhi throw
async function callRpc(name, params, failMessage) {
  const { data, error } = await supabase.rpc(name, params)
  if (error) throw error
  if (failMessage && data?.success === false) throw new Error(data.message || failMessage)
  return data
}

function useMessage() {
  const [message, setMessage] = useState('')
  const [isError, setIsError] = useState(false)
  return [message, isError, (text, error = false) => { setMessage(text); setIsError(error) }]
}

function MessageBox({ message, isError, style }) {
  if (!message) return null
  return (
    <p style={{
      padding: 11, borderRadius: 8, fontSize: 12,
      background: isError ? '#fff1f1' : '#edf8f1', color: isError ? '#b83232' : '#21834c', ...style,
    }}>{message}</p>
  )
}

function DataTable({ head, rows, empty }) {
  return (
    <div className="table-wrapper">
      <table>
        <thead><tr>{head.map((title) => <th key={title}>{title}</th>)}</tr></thead>
        <tbody>
          {empty && rows.length === 0 ? <tr><td colSpan={head.length}>{empty}</td></tr> : rows}
        </tbody>
      </table>
    </div>
  )
}

function calculateBatting(deliveries, players) {
  const batting = {}
  const getRow = (id) => batting[id] || (batting[id] = {
    player_id: id, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: 'not out',
  })

  deliveries.forEach((ball) => {
    if (!ball.striker_id) return
    const row = getRow(ball.striker_id)
    row.runs += Number(ball.batter_runs || 0)
    if (ball.is_legal) row.balls++
    if (Number(ball.batter_runs) === 4) row.fours++
    if (Number(ball.batter_runs) === 6) row.sixes++
    if (ball.wicket_type && ball.dismissed_player_id) {
      getRow(ball.dismissed_player_id).dismissal = getDismissal(ball, players)
    }
  })

  return Object.values(batting)
}

function calculateBowling(deliveries) {
  const bowling = {}

  deliveries.forEach((ball) => {
    if (!ball.bowler_id) return
    const row = bowling[ball.bowler_id] || (bowling[ball.bowler_id] = {
      player_id: ball.bowler_id, runs: 0, wickets: 0, legalBalls: 0, wides: 0, noBalls: 0, maidens: 0,
    })
    const type = ball.extras_type || 'none'

    if (type === 'wide') row.wides += Number(ball.extras_runs || 0)
    if (type === 'no_ball') row.noBalls += Number(ball.extras_runs || 0)
    if (!['bye', 'leg_bye'].includes(type)) row.runs += Number(ball.total_runs || 0)
    if (ball.is_legal) row.legalBalls++
    if (ball.wicket_type && !['Run Out', 'Retired Hurt'].includes(ball.wicket_type)) row.wickets++
  })

  // maiden: ek hi bowler ke 6 legal balls aur us over me 0 run (bye / leg bye nahi ginte)
  const overs = {}
  deliveries.forEach((ball) => {
    if (!ball.bowler_id) return
    const key = `${ball.over_number}|${ball.bowler_id}`
    const over = overs[key] || (overs[key] = { bowlerId: ball.bowler_id, legalBalls: 0, runs: 0 })
    if (ball.is_legal) over.legalBalls++
    if (!['bye', 'leg_bye'].includes(ball.extras_type)) over.runs += Number(ball.total_runs || 0)
  })
  Object.values(overs).forEach((over) => {
    if (over.legalBalls === 6 && over.runs === 0) bowling[over.bowlerId].maidens++
  })

  return Object.values(bowling)
}

function generateBalancedSchedule(teams, matches, matchesPerPair) {
  const pairFixtures = []
  const pairHistory = {}
  const orderedMatches = [...matches].sort(byMatchNumber)
  const lastPlayed = {}
  let currentIndex = 0

  teams.forEach((team) => { lastPlayed[team.id] = -100000 })

  orderedMatches.forEach((match, index) => {
    lastPlayed[match.team1_id] = index
    lastPlayed[match.team2_id] = index
    currentIndex = index + 1
  })

  teams.forEach((teamA, indexA) => {
    teams.slice(indexA + 1).forEach((teamB) => {
      const pairKey = [teamA.id, teamB.id].sort().join('|')
      const existing = orderedMatches.filter((match) =>
        match.stage === 'League' &&
        ((match.team1_id === teamA.id && match.team2_id === teamB.id) ||
          (match.team1_id === teamB.id && match.team2_id === teamA.id))
      )
      const existingAB = existing.filter((match) => match.team1_id === teamA.id).length

      pairHistory[pairKey] = { a: teamA.id, b: teamB.id, countAB: existingAB, countBA: existing.length - existingAB }

      for (let i = 0; i < Math.max(0, matchesPerPair - existing.length); i++) {
        pairFixtures.push({ a: teamA.id, b: teamB.id, pairKey })
      }
    })
  })

  const generated = []
  const warnings = []

  while (pairFixtures.length) {
    const candidates = pairFixtures.map((fixture, index) => {
      const gapA = currentIndex - lastPlayed[fixture.a]
      const gapB = currentIndex - lastPlayed[fixture.b]
      const consecutive =
        lastPlayed[fixture.a] === currentIndex - 1 || lastPlayed[fixture.b] === currentIndex - 1

      return { index, fixture, consecutive, minimumGap: Math.min(gapA, gapB), totalGap: gapA + gapB }
    })

    const available = candidates.some((item) => !item.consecutive)
      ? candidates.filter((item) => !item.consecutive)
      : candidates

    available.sort((a, b) => b.minimumGap - a.minimumGap || b.totalGap - a.totalGap)

    const best = available[0]
    const fixture = best.fixture
    const history = pairHistory[fixture.pairKey]
    const aFirst = history.countAB <= history.countBA

    if (aFirst) history.countAB++
    else history.countBA++

    generated.push({
      team1_id: aFirst ? fixture.a : fixture.b,
      team2_id: aFirst ? fixture.b : fixture.a,
      consecutive: best.consecutive,
    })

    if (best.consecutive) {
      warnings.push({
        matchNumber: generated.length,
        teams: [fixture.a, fixture.b]
          .filter((id) => lastPlayed[id] === currentIndex - 1)
          .map((id) => getTeamName(teams, id)),
      })
    }

    lastPlayed[fixture.a] = currentIndex
    lastPlayed[fixture.b] = currentIndex
    currentIndex++
    pairFixtures.splice(best.index, 1)
  }

  return { fixtures: generated, warnings }
}

const getTossText = (match, teams) => {
  const winner = teams.find((team) => team.id === match.toss_winner_team_id)
  if (!winner || !match.toss_decision) return ''
  return `${winner.team_name} won the toss and elected to ${match.toss_decision.toLowerCase()} first`
}

// strike sirf bhaag ke liye gaye runs se badalti hai; wide / no ball ka +1 nahi ginte
const getRunsForStrike = (ball) =>
  Number(ball.total_runs || 0) - (['wide', 'no_ball'].includes(ball.extras_type) ? 1 : 0)

// striker (highlighted), non-striker aur bowler; Live Score aur Admin dono me same
function PlayerRows({ balls, players, strikerId, nonStrikerId, bowlerId }) {
  const batting = calculateBatting(balls, players)
  const bowler = calculateBowling(balls).find((row) => row.player_id === bowlerId)
  const rowStyle = { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'rgba(255, 255, 255, 0.08)', border: '1px solid rgba(255, 255, 255, 0.1)' }

  return (
    <div style={{ display: 'grid', gap: 4, marginTop: 12, textAlign: 'left', fontSize: 13, color: '#fff' }}>
      {[strikerId, nonStrikerId].map((id, index) => {
        if (!id) return null
        const row = batting.find((item) => item.player_id === id)
        return (
          <span key={id} style={index === 0
            ? {
              ...rowStyle,
              background: 'rgba(16, 185, 129, 0.35)',
              boxShadow: 'none',
              color: '#86efac',
              fontWeight: 800,
            }
            : rowStyle}>
            <span>{getPlayerName(players, id)}{index === 0 ? ' *' : ''}</span>
            <span>{row?.runs || 0} ({row?.balls || 0})</span>
          </span>
        )
      })}
      {bowlerId && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 14, marginTop: 6, paddingTop: 9, borderTop: '1px solid rgba(255, 255, 255, 0.2)' }}>
          <strong>{getPlayerName(players, bowlerId)}</strong>
          <span style={{ color: '#9fd8ff', fontWeight: 700 }}>{bowler?.wickets || 0}-{bowler?.runs || 0} ({getOvers(bowler?.legalBalls)})</span>
        </div>
      )}
    </div>
  )
}

function RunsNeeded({ target, inningsItem, totalOvers }) {
  const runs = Math.max(0, target - Number(inningsItem.total_runs || 0))
  const balls = Math.max(0, Number(totalOvers || 0) * 6 - Number(inningsItem.legal_balls || 0))

  const numberStyle = { color: '#ffd45c', fontSize: 20, fontWeight: 900 }

  return (
    <p style={{ margin: '14px 0 0', textAlign: 'center', fontSize: 14, fontWeight: 600, color: '#dbe8fb' }}>
      <span style={numberStyle}>{runs}</span> {runs === 1 ? 'run' : 'runs'} needed in{' '}
      <span style={numberStyle}>{balls}</span> {balls === 1 ? 'ball' : 'balls'}
    </p>
  )
}

// admin ke chune hue players; jab tak uske baad naya ball na aaya ho tab tak wahi sahi
function getSavedPlayers(inningsItem, balls) {
  const lastSeq = Number(balls[balls.length - 1]?.sequence_no || 0)
  if (!inningsItem.live_striker_id && !inningsItem.live_non_striker_id && !inningsItem.live_bowler_id) return null
  if (Number(inningsItem.live_after_seq || 0) < lastSeq) return null
  return {
    striker: inningsItem.live_striker_id,
    nonStriker: inningsItem.live_non_striker_id,
    bowler: inningsItem.live_bowler_id,
  }
}

function LivePlayers({ inningsItem, deliveries, players }) {
  const balls = deliveries.filter((ball) => ball.innings_id === inningsItem.id)
    .sort((a, b) => a.sequence_no - b.sequence_no)
  const last = balls[balls.length - 1]
  const saved = getSavedPlayers(inningsItem, balls)
  if (saved) {
    return (
      <PlayerRows balls={balls} players={players} bowlerId={saved.bowler}
        strikerId={saved.striker} nonStrikerId={saved.nonStriker} />
    )
  }
  if (!last) return null

  let striker = last.striker_id
  let nonStriker = last.non_striker_id
  if (getRunsForStrike(last) % 2 === 1) [striker, nonStriker] = [nonStriker, striker]
  if (last.is_legal && Number(last.ball_number) === 6) [striker, nonStriker] = [nonStriker, striker]

  const out = last.wicket_type ? last.dismissed_player_id : null

  return (
    <PlayerRows balls={balls} players={players} bowlerId={last.bowler_id}
      strikerId={striker === out ? null : striker} nonStrikerId={nonStriker === out ? null : nonStriker} />
  )
}

// ===== Super Over aur Match Cancelled =====
const CANCEL_REASONS = [
  'Rain', 'Wet outfield', 'Bad light', 'Storm / lightning', 'Unfit pitch or ground',
  'Power failure', 'Serious player injury', 'Crowd disturbance', 'Team unavailable', 'Other',
]
const ExtrasContext = createContext({ extras: {} })

const isTiedMatch = (match, matchInnings) => match?.status === 'Completed' && matchInnings.length === 2 &&
  Number(matchInnings[0].total_runs) === Number(matchInnings[1].total_runs)

// tie match jiska winner super over se abhi nahi nikla
const useTieChecker = () => {
  const { extras } = useContext(ExtrasContext)
  return (match, matchInnings) => isTiedMatch(match, matchInnings) && !extras[match.id]?.super_over?.winnerId
}
const tiedBadgeStyle = { background: '#fef3c7', color: '#854d0e' }

// super over ko normal match jaisi innings aur deliveries me badalta hai
function getSuperInnings(superOver, index) {
  const data = superOver.innings[index]
  const id = `super-${index}`
  const balls = data.balls.map((ball, i) => ({ ...ball, id: `${id}-${i}`, innings_id: id, sequence_no: i + 1 }))
  const current = superOver.status === 'live' && index === superOver.innings.length - 1
  return {
    balls,
    inningsItem: {
      id,
      innings_number: index + 1,
      batting_team_id: data.team,
      total_runs: balls.reduce((sum, ball) => sum + ball.total_runs, 0),
      wickets: balls.filter((ball) => ball.wicket_type && ball.wicket_type !== 'Retired Hurt').length,
      legal_balls: balls.filter((ball) => ball.is_legal).length,
      is_completed: !current,
      ...(current ? {
        live_striker_id: superOver.s, live_non_striker_id: superOver.ns,
        live_bowler_id: superOver.b, live_after_seq: balls.length,
      } : {}),
    },
  }
}

// innings / super over khatam hua ya nahi
function finishSuperInnings(data, match) {
  const index = data.innings.length - 1
  const { inningsItem } = getSuperInnings(data, index)
  const firstRuns = index === 1 ? getSuperInnings(data, 0).inningsItem.total_runs : null
  const ended = inningsItem.wickets >= data.wickets || inningsItem.legal_balls >= data.overs * 6 ||
    (index === 1 && inningsItem.total_runs > firstRuns)
  if (!ended) return data

  const battingId = inningsItem.batting_team_id
  const otherId = battingId === match.team1_id ? match.team2_id : match.team1_id
  const next = { ...data, s: '', ns: '', b: '' }
  if (index === 0) return { ...next, innings: [...data.innings, { team: otherId, balls: [] }] }
  const winnerId = inningsItem.total_runs > firstRuns ? battingId : inningsItem.total_runs < firstRuns ? otherId : null
  return { ...next, status: 'done', winnerId }
}

function useMatchExtras() {
  const [extras, setExtras] = useState({})
  const [awards, setAwards] = useState({})
  const reloadAwards = useCallback(async () => {
    const { data, error } = await supabase.from('cricket_awards').select('award_key, player_id')
    if (!error) setAwards(Object.fromEntries(data.map((row) => [row.award_key, row.player_id])))
  }, [])
  const pending = useRef(0)
  const version = useRef(0)
  const queue = useRef(Promise.resolve())

  const reload = useCallback(async () => {
    const started = version.current
    const { data, error } = await supabase.from('cricket_match_extras').select('*')
    if (error || pending.current || started !== version.current) return
    setExtras(Object.fromEntries(data.map((row) => [row.match_id, row])))
  }, [])

  useEffect(() => {
    reload()
    reloadAwards()
    const timer = window.setInterval(() => { if (!document.hidden) { reload(); reloadAwards() } }, 2000)
    return () => window.clearInterval(timer)
  }, [reload, reloadAwards])

  const saveSuperOver = useCallback((token, matchId, superOver, onError) => {
    pending.current += 1
    version.current += 1
    setExtras((current) => ({ ...current, [matchId]: { ...current[matchId], match_id: matchId, super_over: superOver } }))
    queue.current = queue.current.then(async () => {
      let failed = null
      try {
        await callRpc('cricket_admin_save_super_over', { p_token: token, p_match_id: matchId, p_data: superOver })
      } catch (err) {
        failed = err
      }
      pending.current -= 1
      if (failed) { onError(failed.message || 'Unable to save Super Over.'); reload() }
    })
  }, [reload])

  return { extras, reload, saveSuperOver, awards, reloadAwards }
}

// Live Score / Admin box ke andar: cancel reason
function ExtrasSummary({ match }) {
  const row = useContext(ExtrasContext).extras[match.id]
  if (match.status !== 'Cancelled') return null
  return (
    <p style={{ margin: '14px 0 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: '#fca5a5' }}>
      Match cancelled{row?.cancel_reason ? `: ${row.cancel_reason}` : ''}
    </p>
  )
}

const useSuperOver = (match) => {
  const superOver = useContext(ExtrasContext).extras[match.id]?.super_over
  return match.status === 'Completed' && superOver?.v === 2 && superOver.innings ? superOver : null
}

// normal match jaisa score box
function SuperOverBox({ match, teams, players }) {
  const superOver = useSuperOver(match)
  if (!superOver) return null

  const index = superOver.innings.length - 1
  const { inningsItem, balls } = getSuperInnings(superOver, index)
  const first = index === 1 ? getSuperInnings(superOver, 0).inningsItem : null
  const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }

  return (
    <div style={{ ...scoreBoxStyle, marginBottom: 14 }}>
      <h3 style={{ margin: '0 0 12px', textAlign: 'center', fontSize: 18, color: '#fff' }}>
        SUPER OVER{superOver.status === 'live' ? ' · LIVE' : ''}
      </h3>
      {first && (
        <div style={{ ...rowStyle, fontSize: 13, color: '#c3d4ea', marginBottom: 8 }}>
          <span>{getTeamName(teams, first.batting_team_id)}</span>
          <span>{first.total_runs}/{first.wickets} ({getOvers(first.legal_balls)})</span>
        </div>
      )}
      <div style={{ ...rowStyle, borderTop: '1px solid rgba(255, 255, 255, 0.2)', paddingTop: 10 }}>
        <strong style={{ fontSize: 17 }}>{getTeamName(teams, inningsItem.batting_team_id)}</strong>
        <span style={{ fontSize: 34, fontWeight: 900, color: '#fff' }}>{inningsItem.total_runs}/{inningsItem.wickets}</span>
      </div>
      <div style={{ ...rowStyle, marginTop: 4, fontSize: 12, color: '#c3d4ea' }}>
        <span>{first ? `Target: ${first.total_runs + 1}` : ''}</span>
        <span>Overs: {getOvers(inningsItem.legal_balls)} / {superOver.overs}</span>
      </div>
      {superOver.status === 'live' && (
        <PlayerRows balls={balls} players={players}
          strikerId={superOver.s} nonStrikerId={superOver.ns} bowlerId={superOver.b} />
      )}
      <RecentBalls inningsItem={inningsItem} deliveries={balls} />
      {first && superOver.status === 'live' && (
        <RunsNeeded target={first.total_runs + 1} inningsItem={inningsItem} totalOvers={superOver.overs} />
      )}
      {superOver.status === 'done' && (
        <p style={{ margin: '14px 0 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: '#4ade80' }}>
          {superOver.winnerId ? `${getTeamName(teams, superOver.winnerId)} won the Super Over` : 'Super Over tied'}
        </p>
      )}
    </div>
  )
}

function SuperOverScorecards({ match, teams, players }) {
  const superOver = useSuperOver(match)
  if (!superOver) return null

  const list = superOver.innings.map((item, index) => getSuperInnings(superOver, index))

  return (
    <div>
      <h3 style={{ margin: '18px 0 0', color: '#172d50', fontSize: 16 }}>Super Over</h3>
      <InningsTabs
        inningsList={list.map((item) => item.inningsItem)}
        deliveries={list.flatMap((item) => item.balls)}
        players={players}
        teams={teams}
        startLatest={superOver.status === 'live'}
      />
    </div>
  )
}

function ExtrasAdmin({ token, match, matchInnings, teams, players, onRefreshLive }) {
  const { extras, reload, saveSuperOver } = useContext(ExtrasContext)
  const [choice, setChoice] = useState('super')
  const [overs, setOvers] = useState('1')
  const [wickets, setWickets] = useState(2)
  const [wicketType, setWicketType] = useState('Bowled')
  const [dismissedId, setDismissedId] = useState('')
  const [fielderId, setFielderId] = useState('')
  const [showWicket, setShowWicket] = useState(false)
  const [wicketRuns, setWicketRuns] = useState(0)
  const [noBallRuns, setNoBallRuns] = useState('0')
  const [reason, setReason] = useState('')
  const [otherReason, setOtherReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, messageError, showResult] = useMessage()

  const stored = extras[match.id]?.super_over
  // purane format ka super over ho to naya shuru karna hoga
  const superOver = stored?.innings && stored.v !== 2 ? undefined : stored
  const tied = isTiedMatch(match, matchInnings)
  const canCancel = ['Upcoming', 'Live', 'Innings Break'].includes(match.status)

  const save = (data) => saveSuperOver(token, match.id, data, (text) => showResult(text, true))

  async function cancelMatch() {
    const finalReason = reason === 'Other' ? otherReason.trim() : reason
    if (!finalReason) return showResult('Select the cancellation reason.', true)
    if (!window.confirm(`Cancel Match ${match.match_number || ''}? Reason: ${finalReason}`)) return
    setBusy(true)
    showResult('')
    try {
      await callRpc('cricket_admin_cancel_match', { p_token: token, p_match_id: match.id, p_reason: finalReason })
      await reload()
      await onRefreshLive(match.id)
    } catch (err) {
      showResult(err.message || 'Unable to cancel match.', true)
    } finally {
      setBusy(false)
    }
  }

  // jis team ne match me baad me batting ki, wo Super Over me pehle batting karegi
  function startSuperOver() {
    const total = Number(overs)
    if (!Number.isInteger(total) || total < 1) return showResult('Overs must be a positive whole number.', true)
    save({
      v: 2, overs: total, wickets, status: 'live', winnerId: null, s: '', ns: '', b: '',
      innings: [{ team: matchInnings[1].batting_team_id, balls: [] }],
    })
  }

  const index = superOver?.innings ? superOver.innings.length - 1 : 0

  function undoBall() {
    let innings = superOver.innings
    if (!innings[innings.length - 1].balls.length && innings.length === 2) innings = innings.slice(0, 1)
    const last = innings[innings.length - 1].balls.slice(-1)[0]
    if (!last) return
    innings = innings.map((item, i) => (i === innings.length - 1 ? { ...item, balls: item.balls.slice(0, -1) } : item))
    save({ ...superOver, innings, status: 'live', winnerId: null, s: last.striker_id, ns: last.non_striker_id, b: last.bowler_id })
  }

  function playerSelect(label, value, onChange, list, disabledId = '') {
    return (
      <label className="admin-label">
        {label}
        <select className="admin-control" value={value || ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select {label}</option>
          {list.filter((player) => player.id !== disabledId).map((player) => (
            <option key={player.id} value={player.id}>{player.player_name}</option>
          ))}
        </select>
      </label>
    )
  }

  function renderScoring() {
    const battingId = superOver.innings[index].team
    const bowlingId = battingId === match.team1_id ? match.team2_id : match.team1_id
    const { inningsItem, balls } = getSuperInnings(superOver, index)
    const out = balls.filter((ball) => ball.wicket_type && ball.wicket_type !== 'Retired Hurt')
      .map((ball) => ball.dismissed_player_id)
    // wickets + 1 se zyada batters nahi
    const faced = [...new Set(balls.flatMap((ball) => [ball.striker_id, ball.non_striker_id]))]
    const limitReached = faced.length >= superOver.wickets + 1
    const batters = players.filter((player) => player.team_id === battingId && !out.includes(player.id) &&
      (!limitReached || faced.includes(player.id)))
    const bowlers = players.filter((player) => player.team_id === bowlingId)
    const ready = superOver.s && superOver.ns && superOver.b
    const requiresFielder = ['Caught', 'Run Out', 'Stumped'].includes(wicketType)

    function addBall({ batterRuns = 0, extrasType = 'none', extrasRuns = 0, wicket = null }) {
      const { s, ns, b } = superOver
      if (wicket && !dismissedId) return showResult('Select the dismissed batter.', true)
      if (wicket && requiresFielder && !fielderId) return showResult('Select the fielder for this dismissal.', true)

      const isLegal = extrasType !== 'wide' && extrasType !== 'no_ball'
      const legalBefore = inningsItem.legal_balls
      const ball = {
        over_number: Math.floor(legalBefore / 6), ball_number: (legalBefore % 6) + 1,
        striker_id: s, non_striker_id: ns, bowler_id: b,
        batter_runs: batterRuns, extras_type: extrasType, extras_runs: extrasRuns,
        total_runs: batterRuns + extrasRuns, is_legal: isLegal, wicket_type: wicket,
        dismissed_player_id: wicket ? dismissedId : null,
        fielder_id: wicket && requiresFielder ? fielderId : null,
      }
      let [striker, nonStriker] = [s, ns]
      if (getRunsForStrike(ball) % 2 === 1) [striker, nonStriker] = [nonStriker, striker]
      const overDone = isLegal && (legalBefore + 1) % 6 === 0
      if (overDone) [striker, nonStriker] = [nonStriker, striker]
      if (wicket && striker === dismissedId) striker = ''
      if (wicket && nonStriker === dismissedId) nonStriker = ''

      const innings = superOver.innings.map((item, i) => (i === index ? { ...item, balls: [...item.balls, ball] } : item))
      save(finishSuperInnings({ ...superOver, innings, s: striker, ns: nonStriker, b: overDone ? '' : b }, match))
      setShowWicket(false)
      setDismissedId('')
      setFielderId('')
      setWicketRuns(0)
      showResult('')
    }

    function editBall(ball, change) {
      const edit = applyBallEdit(balls, ball.id, change)
      // saved format me id / innings_id / sequence_no nahi rakhte
      const list = edit.balls.map(({ id, innings_id: inningsId, sequence_no: sequence, ...item }) => item)
      const innings = superOver.innings.map((item, i) => (i === index ? { ...item, balls: list } : item))
      const [striker, nonStriker] = edit.ends(superOver.s, superOver.ns)
      save(finishSuperInnings({ ...superOver, innings, s: striker || '', ns: nonStriker || '' }, match))
    }

    const scoreButton = (key, label, ball, color) => (
      <button key={key} type="button" className="admin-button" disabled={!ready} onClick={() => addBall(ball)}
        style={{ minWidth: 48, ...(color ? { background: color } : {}), ...(ready ? {} : disabledButtonStyle) }}>
        {label}
      </button>
    )
    const wrapStyle = { display: 'flex', gap: 8, flexWrap: 'wrap' }

    return (
      <>
        <h4 style={{ margin: 0 }}>Current Players</h4>
        {playerSelect('Striker', superOver.s, (value) => save({ ...superOver, s: value }), batters, superOver.ns)}
        {playerSelect('Non-Striker', superOver.ns, (value) => save({ ...superOver, ns: value }), batters, superOver.s)}
        {playerSelect('Bowler', superOver.b, (value) => save({ ...superOver, b: value }), bowlers)}
        {!ready && (
          <p style={{ color: '#a56b00', fontSize: 12, margin: 0 }}>Select the batters and bowler to continue scoring.</p>
        )}

        <div>
          <h4 style={{ margin: '0 0 9px' }}>Runs</h4>
          <div style={wrapStyle}>
            {[0, 1, 2, 3, 4, 6].map((runs) => scoreButton(runs, runs, { batterRuns: runs }))}
            {[0, 1, 2, 3, 4, 6].map((runs) => scoreButton(`nb${runs}`, runs ? `NB${runs}` : 'NB',
              { batterRuns: runs, extrasType: 'no_ball', extrasRuns: 1 }, '#a56b00'))}
          </div>
        </div>

        <div>
          <h4 style={{ margin: '0 0 9px' }}>Extras</h4>
          <div style={wrapStyle}>
            {[['Wide (+1)', 'wide'], ['Bye (+1)', 'bye'], ['Leg Bye (+1)', 'leg_bye']]
              .map(([label, type]) => scoreButton(type, label, { extrasType: type, extrasRuns: 1 }))}
          </div>
          <div style={{ ...wrapStyle, alignItems: 'center', marginTop: 10 }}>
            <select value={noBallRuns} onChange={(e) => setNoBallRuns(e.target.value)} className="admin-control" style={{ width: 130 }}>
              {[0, 1, 2, 3, 4, 6].map((runs) => <option key={runs} value={runs}>Bat runs: {runs}</option>)}
            </select>
            {scoreButton('noball', 'No Ball (+1)', { batterRuns: Number(noBallRuns), extrasType: 'no_ball', extrasRuns: 1 })}
          </div>
        </div>

        <div style={{ padding: 14, border: '1px solid #f0d2d2', borderRadius: 9 }}>
          <button type="button" onClick={() => setShowWicket(!showWicket)} style={{ ...dangerButtonStyle, width: '100%' }}>
            {showWicket ? 'Close Wicket Entry' : 'Wicket'}
          </button>
          {showWicket && (
            <div style={{ display: 'grid', gap: 11, marginTop: 13 }}>
              <label className="admin-label">
                Wicket Type
                <select value={wicketType} onChange={(e) => { setWicketType(e.target.value); setFielderId('') }} className="admin-control">
                  {WICKET_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </label>
              {playerSelect('Dismissed Batter', dismissedId, setDismissedId,
                players.filter((player) => player.id === superOver.s || player.id === superOver.ns))}
              {wicketType === 'Run Out' && (
                <label className="admin-label">
                  Runs completed
                  <select value={wicketRuns} onChange={(e) => setWicketRuns(Number(e.target.value))} className="admin-control">
                    {[0, 1, 2, 3, 4].map((runs) => <option key={runs} value={runs}>{runs}</option>)}
                  </select>
                </label>
              )}
              {requiresFielder && playerSelect('Fielder', fielderId, setFielderId, bowlers)}
              <button type="button" className="admin-button admin-button-danger" disabled={!ready}
                onClick={() => addBall({ wicket: wicketType, batterRuns: wicketType === 'Run Out' ? wicketRuns : 0 })}>
                Confirm Wicket
              </button>
            </div>
          )}
        </div>

        <BallEditor key={index} balls={balls} players={players} onSave={editBall} />
      </>
    )
  }

  const boxStyle = { marginTop: 18, display: 'grid', gap: 12 }

  return (
    <>
      {tied && (!superOver || (superOver.status === 'done' && !superOver.winnerId) || superOver.status === 'tied') && (
        <div style={boxStyle}>
          <h4 style={{ margin: 0 }}>{superOver?.innings ? 'Super Over tied' : 'Match tied'}</h4>
          <label className="admin-label">
            Choose result
            <select className="admin-control" value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="super">Super Over</option>
              <option value="share">1 point to each team</option>
            </select>
          </label>
          {choice === 'super' && (
            <>
              <label className="admin-label">
                Overs
                <input type="number" min="1" step="1" className="admin-control" value={overs}
                  onChange={(e) => setOvers(e.target.value)} />
              </label>
              <label className="admin-label">
                Wickets
                <select className="admin-control" value={wickets} onChange={(e) => setWickets(Number(e.target.value))}>
                  {Array.from({ length: 10 }, (_, i) => i + 1).map((number) => <option key={number} value={number}>{number}</option>)}
                </select>
              </label>
            </>
          )}
          <button type="button" className="admin-button"
            onClick={() => (choice === 'super' ? startSuperOver() : save({ status: 'tied', winnerId: null }))}>
            {choice === 'super' ? 'Start Super Over' : 'Confirm Tie'}
          </button>
        </div>
      )}

      {tied && superOver?.innings && (
        <div style={boxStyle}>
          {superOver.status === 'live' && renderScoring()}
          <button type="button" className="admin-button" onClick={undoBall}>Undo Last Super Over Ball</button>
          {superOver.status === 'live' && (
            <button type="button" className="admin-button admin-button-danger"
              onClick={() => window.confirm('Cancel the Super Over and give 1 point to each team?') &&
                save({ status: 'tied', winnerId: null })}>
              Cancel Super Over
            </button>
          )}
        </div>
      )}

      {canCancel && (
        <div style={{ ...boxStyle, padding: 14, border: '1px solid #f0d2d2', borderRadius: 9 }}>
          <label className="admin-label">
            Cancellation reason
            <select className="admin-control" value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Select reason</option>
              {CANCEL_REASONS.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          {reason === 'Other' && (
            <input className="admin-control" placeholder="Enter reason" value={otherReason}
              onChange={(e) => setOtherReason(e.target.value)} />
          )}
          <button type="button" className="admin-button admin-button-danger" onClick={cancelMatch} disabled={busy}>
            {busy ? 'Cancelling...' : 'Match Cancelled'}
          </button>
        </div>
      )}
      <MessageBox message={message} isError={messageError} style={{ marginTop: 10 }} />
    </>
  )
}

// player points: run 1, four +1, six +2, wicket 20, catch 8, stumping 12, run out 6
function getPlayerStats(deliveries, players) {
  const stats = {}
  players.forEach((player) => {
    stats[player.id] = {
      id: player.id, name: player.player_name, teamId: player.team_id, played: new Set(),
      runs: 0, balls: 0, wickets: 0, bowled: 0, conceded: 0, points: 0,
    }
  })

  deliveries.forEach((ball) => {
    const batter = stats[ball.striker_id]
    const bowler = stats[ball.bowler_id]
    const fielder = stats[ball.fielder_id]
    const type = ball.extras_type || 'none'
    ;[batter, stats[ball.non_striker_id], bowler, fielder].forEach((row) => row?.played.add(ball.innings_id))

    if (batter) {
      const runs = Number(ball.batter_runs || 0)
      batter.runs += runs
      if (ball.is_legal) batter.balls++
      batter.points += runs + (runs === 4 ? 1 : 0) + (runs === 6 ? 2 : 0)
    }
    if (bowler) {
      if (ball.is_legal) bowler.bowled++
      if (!['bye', 'leg_bye'].includes(type)) bowler.conceded += Number(ball.total_runs || 0)
      if (ball.wicket_type && !['Run Out', 'Retired Hurt', 'Retired Out', 'Obstructing the Field'].includes(ball.wicket_type)) {
        bowler.wickets++
        bowler.points += 20
      }
    }
    if (ball.wicket_type === 'Caught and Bowled' && bowler) bowler.points += 8
    if (fielder) {
      fielder.points += { Caught: 8, Stumped: 12, 'Run Out': 6 }[ball.wicket_type] || 0
    }
  })

  return Object.values(stats)
}

// A tied regulation match is final for awards only after the tie is confirmed
// or the Super Over has a winner.
function isMatchFinalForAward(match, matchInnings, superOver) {
  if (match?.status !== 'Completed' || superOver?.status === 'live') return false
  if (!isTiedMatch(match, matchInnings)) return true
  return superOver?.status === 'tied' ||
    (superOver?.status === 'done' && Boolean(superOver.winnerId))
}

// sirf admin ka save kiya hua Man of the Match
function usePlayerOfMatch(match, players, matchInnings) {
  const { awards, extras } = useContext(ExtrasContext)
  const id = awards?.[`match:${match.id}`]
  return isMatchFinalForAward(match, matchInnings, extras[match.id]?.super_over)
    ? players.find((player) => player.id === id) || null : null
}

// points ke hisaab se sorted (points column nahi dikhate)
function getStatRows(deliveries, players, innings) {
  // ek match ki dono innings ko ek hi match gino
  const matchOfInnings = Object.fromEntries(innings.map((item) => [item.id, item.match_id]))
  return getPlayerStats(deliveries, players)
    .map((row) => ({ ...row, matches: new Set([...row.played].map((id) => matchOfInnings[id])).size }))
    .sort((a, b) => b.points - a.points || b.runs - a.runs || b.wickets - a.wickets || a.name.localeCompare(b.name))
}

// onSelect diya ho to admin table se player chun sakta hai
function StatsTable({ rows, teams, selectedId, onSelect }) {
  return (
    <div className="innings-scorecard" style={{ marginTop: 0, padding: 8, ...(onSelect ? { maxHeight: 360, overflowY: 'auto' } : {}) }}>
      <DataTable
        head={['Player', 'M', 'Runs', 'Balls', 'Wkts', 'Overs', 'Econ']}
        empty="No players found."
        rows={rows.map((row, index) => (
          <tr key={row.id} onClick={onSelect ? () => onSelect(row.id) : undefined}
            style={onSelect ? { cursor: 'pointer', background: row.id === selectedId ? '#dcfce7' : undefined } : undefined}>
            <td>
              {onSelect && (
                <input type="radio" checked={row.id === selectedId} onChange={() => onSelect(row.id)}
                  aria-label={row.name} style={{ width: 'auto', marginRight: 8 }} />
              )}
              <strong>{index + 1}. {row.name}</strong>
              <div style={{ marginTop: 3, fontSize: 11, color: '#78849a' }}>{getTeamName(teams, row.teamId)}</div>
            </td>
            <td>{row.matches}</td><td>{row.runs}</td><td>{row.balls}</td><td>{row.wickets}</td>
            <td>{getOvers(row.bowled)}</td>
            <td>{row.bowled ? (row.conceded * 6 / row.bowled).toFixed(2) : '-'}</td>
          </tr>
        ))}
      />
    </div>
  )
}

function AwardPicker({ token, awardKey, label, rows, teams }) {
  const { awards, reloadAwards } = useContext(ExtrasContext)
  const [choice, setChoice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, messageError, showResult] = useMessage()
  const value = choice ?? awards?.[awardKey] ?? ''

  async function saveAward() {
    setBusy(true)
    showResult('')
    try {
      await callRpc('cricket_admin_save_award', { p_token: token, p_key: awardKey, p_player_id: value || null })
      await reloadAwards()
      setChoice(null)
      showResult('Saved.')
    } catch (err) {
      showResult(err.message || 'Unable to save.', true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'grid', gap: 8, marginTop: 18 }}>
      <h4 style={{ margin: 0 }}>{label}</h4>
      <StatsTable rows={rows} teams={teams} selectedId={value} onSelect={setChoice} />
      <button type="button" className="admin-button" onClick={saveAward} disabled={busy || !value}>
        {busy ? 'Saving...' : `Save ${label}`}
      </button>
      <MessageBox message={message} isError={messageError} />
    </div>
  )
}

function PlayerStats({ seasonId, matches, innings, deliveries, players, teams }) {
  const seriesId = useContext(ExtrasContext).awards?.[`series:${seasonId}`]
  const rows = getStatRows(deliveries, players, innings)
  const best = rows.find((row) => row.id === seriesId)

  return (
    <section className="content-section">
      <div className="section-heading"><h2>Player Stats</h2></div>
      {best && (
        <div style={{ ...scoreBoxStyle, marginBottom: 14, textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 800, letterSpacing: 1 }}>🏆 PLAYER OF THE SERIES</p>
          <strong style={{ display: 'block', marginTop: 8, fontSize: 20 }}>{best.name}</strong>
          <span style={{ fontSize: 13, color: '#c3d4ea' }}>
            {getTeamName(teams, best.teamId)} · {best.runs} runs · {best.wickets} wickets
          </span>
        </div>
      )}
      <StatsTable rows={rows} teams={teams} />
    </section>
  )
}

function MatchCard({ match, teams, innings, results, deliveries, players, onClick, showToss = false }) {
  const matchInnings = getMatchInnings(innings, match.id)
  const result = results.find((item) => item.match_id === match.id)
  const firstInnings = matchInnings.find((item) => item.innings_number === 1)
  const best = usePlayerOfMatch(match, players, matchInnings)
  const isMatchTied = useTieChecker()
  const tied = isMatchTied(match, matchInnings)
  const tossText = getTossText(match, teams)
  const showTossMessage =
    tossText &&
    (match.status === 'Upcoming' ||
      (showToss && ['Live', 'Innings Break'].includes(match.status) &&
        Number(firstInnings?.legal_balls || 0) < 6))

  const renderTeam = (teamId) => (
    <div className="match-team">
      <strong>{getTeamName(teams, teamId)}</strong>
      {matchInnings.filter((item) => item.batting_team_id === teamId).map((item) => (
        <span key={item.id} className="team-score">
          {item.total_runs}/{item.wickets} ({getOvers(item.legal_balls)} ov)
        </span>
      ))}
    </div>
  )

  // onClick nahi ho to card click nahi hoga (Live Score par sab yahi dikhta hai)
  const Card = onClick ? 'button' : 'div'

  return (
    <Card className={onClick ? 'match-card match-card-button' : 'match-card'} onClick={onClick}>
      <div className="match-card-top">
        <span className="match-stage">
          {getStageLabel(match)}{match.match_number ? ` · Match ${match.match_number}` : ''}
        </span>
        <span className={`status-badge ${statusClass(match.status)}`} style={tied ? tiedBadgeStyle : undefined}>
          {tied ? 'Match Tied' : match.status === 'Upcoming' && match.toss_winner_team_id ? 'Toss Completed' : match.status}
        </span>
      </div>

      <div className="match-teams">
        {renderTeam(match.team1_id)}
        <span className="versus">VS</span>
        {renderTeam(match.team2_id)}
      </div>

      <div className="match-card-bottom">
        <span>{getMatchDate(match, matchInnings, result)}</span>
      </div>

      {showTossMessage && <div className="match-result-text">{tossText}</div>}

      {result?.result_description && <div className="match-result-text">{result.result_description}</div>}
      {best && <div style={{ marginTop: 8, fontSize: 12, fontWeight: 700 }}>⭐ Man of the Match: {best.player_name}</div>}
    </Card>
  )
}

function getResultText(match, matchInnings, result, teams, players) {
  const [first, second] = matchInnings
  const winnerId = result?.winner_team_id
  if (matchInnings.length !== 2 || !winnerId) return result?.result_description || ''
  if (Number(first.total_runs) === Number(second.total_runs)) return result.result_description

  const winner = getTeamName(teams, winnerId)
  if (winnerId === first.batting_team_id) {
    const runs = Number(first.total_runs) - Number(second.total_runs)
    return `${winner} won by ${runs} ${runs === 1 ? 'run' : 'runs'}`
  }

  const teamSize = players.filter((player) => player.team_id === winnerId).length
  const wickets = Math.max(1, Math.min(match.total_wickets || 10, teamSize - 1) - Number(second.wickets))
  const balls = Math.max(0, Number(match.total_overs) * 6 - Number(second.legal_balls))
  return `${winner} won by ${wickets} ${wickets === 1 ? 'wicket' : 'wickets'} (${balls} ${balls === 1 ? 'ball' : 'balls'} remaining)`
}

function RecentBalls({ inningsItem, deliveries }) {
  const recent = deliveries
    .filter((ball) => ball.innings_id === inningsItem.id)
    .sort((a, b) => Number(a.sequence_no || 0) - Number(b.sequence_no || 0))
    .slice(-10)

  if (!recent.length) return null

  const getBallLabel = (ball) => {
    const batterRuns = Number(ball.batter_runs || 0)
    const extrasRuns = Number(ball.extras_runs || 0)
    const type = ball.extras_type || 'none'
    if (ball.wicket_type) return Number(ball.total_runs) ? `${ball.total_runs}+W` : 'W'
    if (type === 'wide') return extrasRuns > 1 ? `${extrasRuns}Wd` : 'Wd'
    if (type === 'no_ball') return batterRuns > 0 ? `${batterRuns}+Nb` : 'Nb'
    if (type === 'bye') return `B${extrasRuns || Number(ball.total_runs || 0)}`
    if (type === 'leg_bye') return `Lb${extrasRuns || Number(ball.total_runs || 0)}`
    return batterRuns === 0 ? '•' : String(batterRuns)
  }

  const getBallClass = (ball) => {
    if (ball.wicket_type) return 'recent-ball wicket'
    const type = ball.extras_type || 'none'
    if (type === 'wide' || type === 'no_ball') return 'recent-ball extra'
    if (Number(ball.batter_runs || 0) === 4) return 'recent-ball boundary'
    if (Number(ball.batter_runs || 0) === 6) return 'recent-ball six'
    if (Number(ball.total_runs || 0) === 0) return 'recent-ball dot'
    return 'recent-ball run'
  }

  return (
    <div className="recent-balls-section" aria-label="Last 10 balls">
      <div className="recent-balls-heading">
        <strong>LAST 10 BALLS</strong>
        {/* <span>Latest delivery on right</span> */}
      </div>
      <div className="recent-balls-list">
        {recent.map((ball) => (
          <span key={ball.id} className={getBallClass(ball)} title={`Over ${ball.over_number}, ball ${ball.ball_number}${ball.wicket_type ? ` · ${ball.wicket_type}` : ''}`}>
            {getBallLabel(ball)}
          </span>
        ))}
      </div>
    </div>
  )
}

function LiveScoreBox({ match, teams, innings, results, deliveries, players }) {
  const matchInnings = getMatchInnings(innings, match.id)
  const first = matchInnings.find((item) => item.innings_number === 1)
  const current = matchInnings.find((item) => !item.is_completed) || matchInnings[matchInnings.length - 1]
  const result = results.find((item) => item.match_id === match.id)
  const resultText = match.status === 'Completed'
    ? getResultText(match, matchInnings, result, teams, players) : ''
  const tossText = !['Completed', 'Cancelled'].includes(match.status) && Number(first?.legal_balls || 0) < 6 ? getTossText(match, teams) : ''
  const target = Number(first?.total_runs || 0) + 1
  const chasing = current?.innings_number === 2
  const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }

  const best = usePlayerOfMatch(match, players, matchInnings)

  return (
    <>
    <SuperOverBox match={match} teams={teams} players={players} />
    <div style={{ ...scoreBoxStyle, marginBottom: 14 }}>
      <h3 style={{ margin: 0, textAlign: 'center', fontSize: 18, color: '#fff' }}>
        {getTeamName(teams, match.team1_id)} <span style={{ color: '#9fd8ff', fontSize: 13 }}>VS</span> {getTeamName(teams, match.team2_id)}
      </h3>
      <p style={{ margin: '4px 0 12px', textAlign: 'center', fontSize: 11, color: '#c3d4ea' }}>
        {getStageLabel(match) && getStageLabel(match) !== 'League' ? `${getStageLabel(match)} · ` : ''}{match.match_number ? `Match ${match.match_number} · ` : ''}
        {getMatchDate(match, matchInnings, result)}
        {match.status === 'Innings Break' ? ' · Innings Break' : ''}
      </p>

      {current && (
        <>
          <div style={{ ...rowStyle, borderTop: '1px solid rgba(255, 255, 255, 0.2)', paddingTop: 10 }}>
            <strong style={{ fontSize: 17 }}>{getTeamName(teams, current.batting_team_id)}</strong>
            <span style={{ fontSize: 34, fontWeight: 900, color: '#fff' }}>{current.total_runs}/{current.wickets}</span>
          </div>
          <div style={{ ...rowStyle, marginTop: 4, fontSize: 12, color: '#c3d4ea' }}>
            <span>{chasing ? `Target: ${target}` : ''}</span>
            <span>Overs: {getOvers(current.legal_balls)} / {match.total_overs}</span>
          </div>
          {(!current.is_completed || match.status === 'Innings Break') && <LivePlayers inningsItem={current} deliveries={deliveries} players={players} />}
          <RecentBalls inningsItem={current} deliveries={deliveries} />
          {chasing && !current.is_completed && (
            <RunsNeeded target={target} inningsItem={current} totalOvers={match.total_overs} />
          )}
        </>
      )}

      <ExtrasSummary match={match} />
      {resultText && (
        <p style={{ margin: '14px 0 0', textAlign: 'center', fontSize: 15, fontWeight: 800, color: '#4ade80' }}>{resultText}</p>
      )}
      {best && (
        <p style={{ margin: '10px 0 0', textAlign: 'center', fontSize: 13, fontWeight: 700, color: '#fff' }}>
          ⭐ Man of the Match: {best.player_name}
        </p>
      )}
      {tossText && <p style={{ margin: '12px 0 0', textAlign: 'center', fontSize: 13, color: '#dbe8fb' }}>{tossText}</p>}
    </div>
    </>
  )
}

function InningsScorecard({ inningsItem, deliveries, players, teams }) {
  const balls = deliveries.filter((ball) => ball.innings_id === inningsItem.id)
    .sort((a, b) => a.sequence_no - b.sequence_no)
  const batting = calculateBatting(balls, players)
  const bowling = calculateBowling(balls)
  balls.forEach((ball) => [ball.striker_id, ball.non_striker_id].forEach((id) => {
    if (id && !batting.some((row) => row.player_id === id)) {
      batting.push({ player_id: id, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: 'not out' })
    }
  }))

  // jin players ne abhi ball nahi kheli / daali, unhe bhi table me dikhao
  const saved = inningsItem.is_completed ? null : getSavedPlayers(inningsItem, balls)
  if (saved) {
    ;[saved.striker, saved.nonStriker].forEach((id) => {
      if (id && !batting.some((row) => row.player_id === id)) {
        batting.push({ player_id: id, runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: 'not out' })
      }
    })
    if (saved.bowler && !bowling.some((row) => row.player_id === saved.bowler)) {
      bowling.push({ player_id: saved.bowler, runs: 0, wickets: 0, legalBalls: 0, wides: 0, noBalls: 0, maidens: 0 })
    }
  }
  const extras = balls.reduce((total, ball) => total + Number(ball.extras_runs || 0), 0)
  const extrasDetail = [['wide', 'WD'], ['no_ball', 'NB'], ['bye', 'B'], ['leg_bye', 'LB']]
    .map(([type, label]) => [label, balls.filter((ball) => ball.extras_type === type)
      .reduce((total, ball) => total + Number(ball.extras_runs || 0), 0)])
    .filter(([, runs]) => runs > 0)
    .map(([label, runs]) => `${label} ${runs}`).join(', ')

  return (
    <section className="innings-scorecard">
      <div className="innings-heading">
        <div>
          <h3>{getTeamName(teams, inningsItem.batting_team_id)}</h3>
          <p>Innings {inningsItem.innings_number}</p>
        </div>
        <strong>{inningsItem.total_runs}/{inningsItem.wickets}</strong>
        <span>{getOvers(inningsItem.legal_balls)} overs</span>
      </div>

      <h4>Batting</h4>
      <div style={{ color: '#1f2937' }}>
      <DataTable
        head={['Batter', 'R', 'B', '4s', '6s', 'SR']}
        empty="Batting data not available"
        rows={batting.map((player) => (
          <tr key={player.player_id}>
            <td>
              <strong>{getPlayerName(players, player.player_id)}</strong>
              <div style={{ marginTop: 4, fontSize: 11, color: '#78849a' }}>{player.dismissal}</div>
            </td>
            <td>{player.runs}</td><td>{player.balls}</td>
            <td>{player.fours}</td><td>{player.sixes}</td>
            <td>{player.balls ? (player.runs * 100 / player.balls).toFixed(2) : '0.00'}</td>
          </tr>
        ))}
      />
      </div>

      <div className="innings-summary" style={{ flexWrap: 'nowrap' }}>
        <span>Extras</span>
        <span>{extras}{extrasDetail ? ` (${extrasDetail})` : ''}</span>
      </div>
      <div className="innings-summary" style={{ flexWrap: 'nowrap', borderTop: '1px solid #edf0f4' }}>
        <strong>Total</strong>
        <strong>{inningsItem.total_runs}/{inningsItem.wickets}</strong>
      </div>

      <h4>Bowling</h4>
      <div style={{ color: '#1f2937' }}>
      <DataTable
        head={['Bowler', 'O', 'R', 'M', 'W', 'ECO']}
        empty="Bowling data not available"
        rows={bowling.map((player) => (
          <tr key={player.player_id}>
            <td><strong>{getPlayerName(players, player.player_id)}</strong></td>
            <td>{getOvers(player.legalBalls)}</td>
            <td>{player.runs}</td><td>{player.maidens}</td><td>{player.wickets}</td>
            <td>{player.legalBalls ? (player.runs * 6 / player.legalBalls).toFixed(2) : '0.00'}</td>
          </tr>
        ))}
      />
      </div>
    </section>
  )
}

// Cricbuzz jaisa: upar innings tabs, niche ek innings ka scorecard
function InningsTabs({ inningsList, deliveries, players, teams, startLatest = false }) {
  const [selectedId, setSelectedId] = useState(null)
  const shown = inningsList.find((item) => item.id === selectedId) ||
    inningsList[startLatest ? inningsList.length - 1 : 0]
  if (!shown) return null

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, margin: '14px 0 10px' }}>
        {inningsList.map((item) => {
          const active = item.id === shown.id
          return (
            <button key={item.id} type="button" onClick={() => setSelectedId(item.id)}
              style={{
                flex: 1, minWidth: 0, padding: '10px 8px', borderRadius: 9, cursor: 'pointer', color: '#111827',
                border: '1px solid #e5e7eb', borderBottom: active ? '3px solid #16a34a' : '3px solid #e5e7eb',
                background: active ? '#fff' : '#f3f4f6',
              }}>
              <strong style={{ display: 'block', fontSize: 13 }}>
                {item.innings_number === 1 ? '1st' : '2nd'} Innings
              </strong>
              <span style={{ display: 'block', fontSize: 12, marginTop: 3, overflowWrap: 'anywhere' }}>
                {getTeamName(teams, item.batting_team_id)} {item.total_runs}/{item.wickets} ({getOvers(item.legal_balls)})
              </span>
            </button>
          )
        })}
      </div>
      <InningsScorecard key={shown.id} inningsItem={shown} deliveries={deliveries} players={players} teams={teams} />
    </div>
  )
}

function MatchDetails({ match, teams, innings, results, deliveries, players, onBack }) {
  const matchInnings = getMatchInnings(innings, match.id)
  const result = results.find((item) => item.match_id === match.id)
  const isMatchTied = useTieChecker()
  const tied = isMatchTied(match, matchInnings)

  const best = usePlayerOfMatch(match, players, matchInnings)

  return (
    <div className="match-details-page">
      <button className="back-button" onClick={onBack}>Back</button>

      <section className="match-detail-header">
        <span>{getStageLabel(match)} {match.match_number ? `· Match ${match.match_number}` : ''}</span>
        <span className={`status-badge ${statusClass(match.status)}`} style={tied ? tiedBadgeStyle : undefined}>{tied ? 'Match Tied' : match.status}</span>
        <h2>{getTeamName(teams, match.team1_id)} vs {getTeamName(teams, match.team2_id)}</h2>
        <p>{getMatchDate(match, matchInnings, result)}</p>
        <p>{match.total_overs} Overs</p>
        {!result && Number(matchInnings.find((item) => item.innings_number === 1)?.legal_balls || 0) < 6 &&
          getTossText(match, teams) && <div className="detail-result">{getTossText(match, teams)}</div>}
        {result?.result_description && <div className="detail-result" style={{ color: '#4ade80' }}>{result.result_description}</div>}
        {best && <p>⭐ Man of the Match: {best.player_name}</p>}
      </section>

      <SuperOverScorecards match={match} teams={teams} players={players} />

      {matchInnings.length === 0 ? (
        <div className="empty-state">Scorecard will be available once the match starts.</div>
      ) : (
        <InningsTabs inningsList={matchInnings} deliveries={deliveries} players={players} teams={teams} />
      )}
    </div>
  )
}

// points table me sirf League matches; semi final / final nahi ginte
function getLeagueTable(rows, matches, innings, results, players) {
  const playoffPlayed = results.some((item) => item.superOver) || matches.some((match) =>
    match.status === 'Cancelled' || (match.stage !== 'League' && match.status === 'Completed'))
  if (!playoffPlayed) return rows

  const table = {}
  rows.forEach((row) => {
    table[row.team_id] = {
      ...row, matches_played: 0, wins: 0, losses: 0, ties: 0, no_results: 0, points: 0,
      scored: 0, faced: 0, conceded: 0, bowled: 0,
    }
  })

  matches.filter((match) => match.stage === 'League' && ['Completed', 'Cancelled'].includes(match.status)).forEach((match) => {
    const sides = [table[match.team1_id], table[match.team2_id]]
    if (!sides[0] || !sides[1]) return
    const result = results.find((item) => item.match_id === match.id)
    const winnerId = result?.winner_team_id
    const tied = !winnerId && /tie/i.test(result?.result_type || '')
    sides.forEach((row) => {
      row.matches_played++
      if (winnerId === row.team_id) { row.wins++; row.points += 2 }
      else if (winnerId) row.losses++
      else if (tied) { row.ties++; row.points++ }
      else { row.no_results++; row.points++ }
    })
    if (!winnerId && !tied) return

    getMatchInnings(innings, match.id).forEach((item) => {
      const batting = table[item.batting_team_id]
      const bowling = table[item.bowling_team_id]
      if (!batting || !bowling) return
      const teamSize = players.filter((player) => player.team_id === item.batting_team_id).length
      const allOut = Number(item.wickets) >= Math.min(match.total_wickets || 10, teamSize - 1)
      const balls = allOut ? Number(match.total_overs) * 6 : Number(item.legal_balls || 0)
      batting.scored += Number(item.total_runs || 0)
      batting.faced += balls
      bowling.conceded += Number(item.total_runs || 0)
      bowling.bowled += balls
    })
  })

  return Object.values(table).map((row) => ({
    ...row,
    net_run_rate: (row.faced ? row.scored * 6 / row.faced : 0) - (row.bowled ? row.conceded * 6 / row.bowled : 0),
  })).sort((a, b) => b.points - a.points || b.net_run_rate - a.net_run_rate)
}

const boardStyle = {
  padding: '0 0 10px', borderRadius: 16, overflow: 'hidden', color: '#172033', background: '#fff',
  border: '1px solid #e3e9f1', boxShadow: '0 10px 28px rgba(20, 38, 70, 0.1)',
}
const boardTitleStyle = {
  margin: '0 0 8px', padding: '15px 12px', textAlign: 'center', fontSize: 20, fontWeight: 900, letterSpacing: 2,
  color: '#fff', background: '#111c30', borderBottom: '3px solid #16a34a',
}

// IPL jaisa points board; league khatam hone par qualified teams dotted box me
function PointsBoard({ rows, teams, matches }) {
  const league = matches.filter((match) => match.stage === 'League')
  const leagueDone = league.length > 0 && league.every((match) => ['Completed', 'Cancelled'].includes(match.status))
  const qualified = leagueDone ? 3 : 0
  const lineStyle = { display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 4, padding: '10px 6px', fontSize: 12 }
  const cell = (width) => ({ width, flex: 'none', textAlign: 'center' })

  const line = (row, index) => {
    const team = teams.find((item) => item.id === row.team_id)
    const nrr = Number(row.net_run_rate || 0)
    return (
      <div key={row.id} style={{ ...lineStyle, borderBottom: '1px solid #edf0f4' }}>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, textTransform: 'uppercase' }}>
          {team?.logo_url
            ? <img src={team.logo_url} alt="" style={{ width: 24, height: 24, flex: 'none', objectFit: 'contain' }} />
            : <span style={{ width: 24, flex: 'none' }} />}
          <span style={{ overflowWrap: 'anywhere' }}>{getTeamName(teams, row.team_id)}</span>
        </span>
        <span style={cell(26)}>{row.matches_played}</span>
        <span style={cell(26)}>{row.wins}</span>
        <span style={cell(26)}>{row.losses}</span>
        <span style={cell(52)}>{nrr > 0 ? '+' : ''}{nrr.toFixed(3)}</span>
        <strong style={{ ...cell(30), fontSize: 14 }}>{row.points}</strong>
      </div>
    )
  }

  return (
    <div style={boardStyle}>
      <h2 style={boardTitleStyle}>POINTS TABLE</h2>
      <div style={{ ...lineStyle, fontWeight: 800, color: '#78849a', fontSize: 11 }}>
        <span style={{ flex: 1 }}>TEAMS</span>
        <span style={cell(26)}>M</span><span style={cell(26)}>W</span><span style={cell(26)}>L</span>
        <span style={cell(52)}>NRR</span><span style={cell(30)}>PTS</span>
      </div>
      {qualified > 0 && (
        <div style={{ border: '2px dashed #16a34a', borderRadius: 10, background: '#f0fdf4', margin: '0 4px' }}>
          {rows.slice(0, qualified).map(line)}
        </div>
      )}
      {rows.slice(qualified).map((row, index) => line(row, index + qualified))}
    </div>
  )
}

// playoff bracket: pehle sample, league khatam hote hi teams apne aap
function PlayoffFlow({ season, matches, results, pointsTable, teams }) {
  const twoSemis = Number(season?.playoff_format) === 2
  const league = matches.filter((match) => match.stage === 'League')
  const leagueDone = league.length > 0 && league.every((match) => ['Completed', 'Cancelled'].includes(match.status))
  const playoffs = matches.filter((match) => getStageLabel(match) !== 'League').sort(byMatchNumber)
  const isFinal = (match) => /final/i.test(getStageLabel(match)) && !/semi|quarter/i.test(getStageLabel(match))
  const semis = playoffs.filter((match) => !isFinal(match))
  const final = playoffs.find(isFinal)

  // har slot: team id (pata ho to) aur sample naam
  const rank = (index, label) => ({ id: leagueDone ? pointsTable[index]?.team_id : null, label })
  const winnerId = (match) => results.find((item) => item.match_id === match?.id)?.winner_team_id
  const winner = (match, label) => ({ id: winnerId(match), label })
  const loser = (match, label) => {
    const won = winnerId(match)
    return { id: won ? (won === match.team1_id ? match.team2_id : match.team1_id) : null, label }
  }
  const sides = (match, first, second) => [
    match?.team1_id ? { ...first, id: match.team1_id } : first,
    match?.team2_id ? { ...second, id: match.team2_id } : second,
  ]

  const first = rank(0, '1st Place')
  const second = rank(1, '2nd Place')
  const third = rank(2, '3rd Place')
  const fourth = rank(3, '4th Place')
  const semi1 = twoSemis ? sides(semis[0], first, second) : sides(semis[0], second, third)
  const semi2 = twoSemis ? sides(semis[1], loser(semis[0], 'SF1 Loser'), third) : null
  const finalSides = twoSemis
    ? sides(final, winner(semis[0], 'SF1 Winner'), winner(semis[1], 'SF2 Winner'))
    : sides(final, first, winner(semis[0], 'Semi Winner'))

  const slot = (team, x, y, color = '#cbd5e1', fill = '#fff') => {
    const data = teams.find((item) => item.id === team.id)
    const name = data?.team_name || team.label
    // lamba naam do line me
    const lines = ['']
    name.split(' ').forEach((word) => {
      const last = lines[lines.length - 1]
      if (!last) lines[lines.length - 1] = word
      else if (`${last} ${word}`.length <= 12) lines[lines.length - 1] = `${last} ${word}`
      else lines.push(word)
    })
    return (
      <g key={`${x}-${y}`}>
        <rect x={x} y={y} width="102" height="34" rx="8" fill={fill} stroke={color} strokeWidth="1.5" />
        {data?.logo_url
          ? <image href={data.logo_url} x={x + 4} y={y + 7} width="20" height="20" preserveAspectRatio="xMidYMid meet" />
          : <circle cx={x + 14} cy={y + 17} r="7" fill={color} />}
        {lines.slice(0, 2).map((text, index) => (
          <text key={index} x={x + 27} y={y + (lines.length > 1 ? 14 + index * 11 : 21)}
            fontSize="9" fontWeight="800" fill="#172033">{text.slice(0, 13)}</text>
        ))}
      </g>
    )
  }
  const heading = (text, x, y) => (
    <text x={x} y={y} textAnchor="middle" fontSize="10" fontWeight="900" letterSpacing="0.5" fill="#64748b">{text}</text>
  )
  const link = (d, arrow = true, dash) => (
    <path d={d} fill="none" stroke="#111c30" strokeWidth="1.5" strokeDasharray={dash}
      markerEnd={arrow ? 'url(#playoff-arrow)' : undefined} />
  )
  const champion = winnerId(final)
  // ek match ke dono teams ke bahar dotted box
  const matchBox = (title, x, y, color) => (
    <g>
      <rect x={x} y={y} width="112" height="102" rx="12" fill="none" stroke={color} strokeWidth="1.5" strokeDasharray="4 4" />
      {heading(title, x + 56, y - 6)}
    </g>
  )
  const semiColor = '#2563eb'
  const finalColor = '#d97706'

  return (
    <div style={{ ...boardStyle, marginTop: 20 }}>
      <h2 style={boardTitleStyle}>PLAYOFFS</h2>
      {!leagueDone && <p style={{ margin: 0, textAlign: 'center', fontSize: 11, color: '#78849a' }}>Sample</p>}
      <svg viewBox={`0 0 412 ${twoSemis ? 300 : 222}`} role="img" aria-label="Playoff flow"
        style={{ display: 'block', width: '100%', maxWidth: 700, margin: '10px auto 0' }}>
        <defs>
          <marker id="playoff-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0 0 L8 4 L0 8 Z" fill="#111c30" />
          </marker>
        </defs>
        <rect x="4" y="30" width="112" height="170" rx="10" fill="#f8fafc" stroke="#405d96" strokeWidth="1.5" />
        {heading('POINTS TABLE', 60, 22)}
        {slot(first, 9, 40, '#16a34a', '#f0fdf4')}{slot(second, 9, 80, '#16a34a', '#f0fdf4')}
        {slot(third, 9, 120, '#16a34a', '#f0fdf4')}{slot(fourth, 9, 160, '#cbd5e1', '#f1f5f9')}
        {/* <text x="60" y="212" textAnchor="middle" fontSize="9" fill="#94a3b8">4th: not qualified</text> */}
        {twoSemis ? (
          <>
            {matchBox('SEMI FINAL 1', 146, 28, semiColor)}
            {slot(semi1[0], 151, 40, semiColor)}{slot(semi1[1], 151, 84, semiColor)}
            {matchBox('SEMI FINAL 2', 146, 188, semiColor)}
            {slot(semi2[0], 151, 200, semiColor)}{slot(semi2[1], 151, 244, semiColor)}
            {matchBox('FINAL', 296, 106, finalColor)}
            {slot(finalSides[0], 301, 118, finalColor, '#fffbeb')}{slot(finalSides[1], 301, 162, finalColor, '#fffbeb')}
            {link('M111 57 H151')}{link('M111 97 H131 V101 H151')}{link('M111 137 H131 V261 H151')}
            {link('M240 130 V200', true, '5 4')}
            <text x="246" y="160" fontSize="9" fill="#64748b">loser</text>
            {link('M253 57 H268 V101 H253', false)}{link('M268 79 H282 V135 H301')}
            {link('M253 217 H268 V261 H253', false)}{link('M268 239 H282 V179 H301')}
          </>
        ) : (
          <>
            {matchBox('SEMI FINAL', 146, 88, semiColor)}
            {slot(semi1[0], 151, 100, semiColor)}{slot(semi1[1], 151, 144, semiColor)}
            {matchBox('FINAL', 296, 28, finalColor)}
            {slot(finalSides[0], 301, 40, finalColor, '#fffbeb')}{slot(finalSides[1], 301, 84, finalColor, '#fffbeb')}
            {link('M111 57 H301')}
            {link('M111 97 H131 V117 H151')}{link('M111 137 H125 V161 H151')}
            {link('M253 117 H268 V161 H253', false)}{link('M268 139 H282 V101 H301')}
          </>
        )}
        {champion && (
          <text x="352" y={twoSemis ? 232 : 150} textAnchor="middle" fontSize="10" fontWeight="900" fill="#15803d">
            🏆 {getTeamName(teams, champion)}
          </text>
        )}
      </svg>
    </div>
  )
}

function AdminLogin({ onLogin }) {
  const [adminName, setAdminName] = useState('')
  const [secretCode, setSecretCode] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [loginError, setLoginError] = useState('')

  const fields = [
    ['Admin Name', 'text', adminName, setAdminName, 'Enter Admin Name', 'username'],
    ['Secret Code', 'password', secretCode, setSecretCode, 'Enter Secret Code', 'off'],
    ['Password', 'password', password, setPassword, 'Enter Password', 'current-password'],
  ]

  async function handleSubmit(event) {
    event.preventDefault()
    setLoginError('')
    setSubmitting(true)

    try {
      const data = await callRpc('cricket_admin_login', {
        p_admin_name: adminName.trim(),
        p_secret_code: secretCode,
        p_password: password,
      })

      if (!data?.success || !data?.token) {
        setLoginError(data?.message || 'Login failed. Please try again.')
        return
      }

      localStorage.setItem(ADMIN_SESSION_KEY, data.token)
      onLogin(data.token)
    } catch (err) {
      setLoginError(err.message || 'Unable to login.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="content-section admin-login-section">
      <div className="admin-login-card">
        <div className="admin-login-icon">🏏</div>
        <h2>Admin Login</h2>
        <p className="admin-login-subtitle">Tawarewadi Premier League Management</p>

        <form onSubmit={handleSubmit} className="admin-login-form">
          {fields.map(([label, type, value, setValue, placeholder, autoComplete]) => (
            <label key={label} className="admin-field">
              {label}
              <input className="admin-input" type={type} value={value} onChange={(e) => setValue(e.target.value)}
                placeholder={placeholder} autoComplete={autoComplete} required />
            </label>
          ))}

          {loginError && <p className="admin-login-error">{loginError}</p>}
          <button type="submit" className="admin-login-button" disabled={submitting}>
            {submitting ? 'Logging in...' : 'Login to Admin Panel'}
          </button>
        </form>
        <p className="admin-login-footer">Authorized management access only</p>
      </div>
    </section>
  )
}

function getSeasonNumber(seasonName) {
  const match = seasonName?.match(/season\s*(\d+)/i)
  return match ? Number(match[1]) : null
}

const FIELDER_WICKETS = ['Caught', 'Run Out', 'Stumped']
// in wickets ke saath bhaage hue run bhi ho sakte hain
const RUN_WICKETS = ['Run Out', 'Obstructing the Field', 'Retired Hurt', 'Retired Out']

// ball ke baad kaun kis end par hai; out batter ki jagah null
function getEndsAfter(ball) {
  let ends = [ball.striker_id, ball.non_striker_id]
  if (getRunsForStrike(ball) % 2 === 1) ends.reverse()
  if (ball.is_legal && Number(ball.ball_number) === 6) ends.reverse()
  return ends.map((id) => (ball.wicket_type && id === ball.dismissed_player_id ? null : id))
}

// ek ball badalne par baad wali balls ke batters bhi theek karta hai
function applyBallEdit(balls, ballId, change) {
  const at = balls.findIndex((ball) => ball.id === ballId)
  const old = balls[at]
  const type = old.extras_type || 'none'
  const batterRuns = ['none', 'no_ball'].includes(type) ? change.runs : 0
  const extrasRuns = type === 'wide' ? 1 + change.runs : type === 'no_ball' ? 1 : type === 'none' ? 0 : change.runs
  const edited = {
    ...old,
    batter_runs: batterRuns, extras_runs: extrasRuns, total_runs: batterRuns + extrasRuns,
    wicket_type: change.wicket,
    dismissed_player_id: change.wicket ? change.dismissedId : null,
    fielder_id: change.wicket && FIELDER_WICKETS.includes(change.wicket) ? change.fielderId : null,
  }

  const later = balls.slice(at + 1)
  const oldEnds = getEndsAfter(old)
  const newEnds = getEndsAfter(edited)
  const replacement = oldEnds.includes(null)
    ? later.flatMap((ball) => [ball.striker_id, ball.non_striker_id]).find((id) => id && !oldEnds.includes(id))
    : change.newBatterId
  const from = oldEnds.map((id) => id || replacement)
  const to = newEnds.map((id) => id || replacement)
  const move = (id) => (id && id === from[0] ? to[0] : id && id === from[1] ? to[1] : id)

  return {
    balls: balls.map((ball, i) => {
      if (i === at) return edited
      if (i < at) return ball
      return {
        ...ball, striker_id: move(ball.striker_id), non_striker_id: move(ball.non_striker_id),
        dismissed_player_id: move(ball.dismissed_player_id),
      }
    }),
    // abhi crease par jo hain unhe bhi badlo
    ends: (striker, nonStriker) => (later.length
      ? [move(striker), move(nonStriker)]
      : newEnds.map((id) => id || '')),
  }
}

// live match me galat ball ko theek karne ke liye
function BallEditor({ balls, players, disabled, onSave }) {
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState({})

  if (!balls.length) return null

  const names = { wide: 'Wide', no_ball: 'No Ball', bye: 'Bye', leg_bye: 'Leg Bye' }
  const teamOf = (id) => players.find((player) => player.id === id)?.team_id
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }))
  const select = (label, key, options) => (
    <label className="admin-label">
      {label}
      <select className="admin-control" value={form[key] ?? ''} onChange={(e) => set(key, e.target.value)}>
        <option value="">Select {label}</option>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  )

  function startEdit(ball) {
    setEditingId(ball.id)
    setForm({
      runs: getRunsForStrike(ball), isWicket: Boolean(ball.wicket_type), wicket: ball.wicket_type || 'Bowled',
      dismissedId: ball.dismissed_player_id || ball.striker_id, fielderId: ball.fielder_id || '', newBatterId: '',
    })
  }

  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <h4 style={{ margin: 0 }}>Ball by Ball</h4>
      {[...balls].reverse().slice(0, 12).map((ball) => {
        const editing = editingId === ball.id
        const runsAllowed = !form.isWicket || RUN_WICKETS.includes(form.wicket)
        const needsFielder = form.isWicket && FIELDER_WICKETS.includes(form.wicket)
        const needsNewBatter = editing && form.isWicket && !ball.wicket_type && ball !== balls[balls.length - 1]
        const batting = players.filter((player) => player.team_id === teamOf(ball.striker_id) &&
          ![ball.striker_id, ball.non_striker_id].includes(player.id))
        const bowling = players.filter((player) => player.team_id === teamOf(ball.bowler_id))
        const incomplete = (needsFielder && form.wicket !== 'Run Out' && !form.fielderId) ||
          (needsNewBatter && !form.newBatterId)

        const save = async () => {
          await onSave(ball, {
            runs: runsAllowed ? Number(form.runs) : 0,
            wicket: form.isWicket ? form.wicket : null,
            dismissedId: form.isWicket ? form.dismissedId : null,
            fielderId: needsFielder ? form.fielderId || null : null,
            newBatterId: needsNewBatter ? form.newBatterId : null,
          })
          setEditingId(null)
        }

        return (
          <div key={ball.id} style={{ display: 'grid', gap: 8, padding: '7px 10px', border: '1px solid #e3e9f1', borderRadius: 8, fontSize: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ flex: 1, minWidth: 130 }}>
                <strong>{ball.over_number}.{ball.ball_number}</strong> {getPlayerName(players, ball.striker_id)} · {ball.total_runs} run(s)
                {names[ball.extras_type] ? ` · ${names[ball.extras_type]}` : ''}{ball.wicket_type ? ` · ${ball.wicket_type}` : ''}
              </span>
              {!editing && (
                <button type="button" className="admin-button" disabled={disabled || String(ball.id).startsWith('temp-')}
                  onClick={() => startEdit(ball)}>Edit</button>
              )}
            </div>
            {editing && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                  <input type="checkbox" checked={form.isWicket} onChange={(e) => set('isWicket', e.target.checked)}
                    style={{ width: 'auto' }} />
                  Wicket
                </label>
                {form.isWicket && (
                  <>
                    {select('Wicket Type', 'wicket', WICKET_TYPES.map((type) => [type, type]))}
                    {select('Dismissed Batter', 'dismissedId',
                      [ball.striker_id, ball.non_striker_id].map((id) => [id, getPlayerName(players, id)]))}
                    {needsFielder && select('Fielder', 'fielderId', bowling.map((player) => [player.id, player.player_name]))}
                    {needsNewBatter && select('New Batter', 'newBatterId', batting.map((player) => [player.id, player.player_name]))}
                  </>
                )}
                {runsAllowed && (
                  <label className="admin-label">
                    Runs (0-6)
                    <input type="number" inputMode="numeric" min="0" max="6" step="1" className="admin-control"
                      value={form.runs ?? ''} onChange={(e) => set('runs', e.target.value)} />
                  </label>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="admin-button" disabled={disabled || incomplete || !form.dismissedId || (runsAllowed && !/^[0-6]$/.test(String(form.runs)))}
                    onClick={save}>Save</button>
                  <button type="button" className="admin-button" onClick={() => setEditingId(null)}>Cancel</button>
                </div>
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

function AdminScoring({ token, teams, players, matches, innings, results, deliveries, onRefreshLive, onBeginWrite, onEndWrite }) {
  const { extras: matchExtras } = useContext(ExtrasContext)
  const isMatchTied = useTieChecker()
  const [selectedMatchId, setSelectedMatchId] = useState('')
  const [tossWinnerId, setTossWinnerId] = useState('')
  const [tossDecision, setTossDecision] = useState('Bat')
  const [tossSaved, setTossSaved] = useState(false)
  const [strikerId, setStrikerId] = useState('')
  const [nonStrikerId, setNonStrikerId] = useState('')
  const [bowlerId, setBowlerId] = useState('')
  const [dismissedId, setDismissedId] = useState('')
  const [wicketType, setWicketType] = useState('Bowled')
  const [fielderId, setFielderId] = useState('')
  const [showWicket, setShowWicket] = useState(false)
  const [wicketRuns, setWicketRuns] = useState(0)
  const [noBallRuns, setNoBallRuns] = useState('0')
  const [oversInput, setOversInput] = useState('10')
  const [wicketsInput, setWicketsInput] = useState('10')
  const [busy, setBusy] = useState(false)
  const [restartBusy, setRestartBusy] = useState(false)
  const [message, messageError, showResult] = useMessage()

  // balls line me lagkar save hoti hain, admin ko wait nahi karna padta
  const [saving, setSaving] = useState(0)
  const queueRef = useRef(Promise.resolve())
  const queuedRef = useRef(0)
  const failRef = useRef(0)
  const handledSeqRef = useRef(0)
  const lastClickRef = useRef(0)

  useEffect(() => {
    if (!saving) return undefined
    const warn = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saving])

  const sortedMatches = useMemo(() => [...matches].sort(byMatchNumber), [matches])

  const selectedMatch = matches.find((match) => match.id === selectedMatchId)
  const matchInnings = selectedMatch ? getMatchInnings(innings, selectedMatch.id) : []
  const currentInnings = matchInnings.find((item) => !item.is_completed)
  const firstInnings = matchInnings.find((item) => item.innings_number === 1)

  const isUpcoming = selectedMatch?.status === 'Upcoming'
  const isBreak = selectedMatch?.status === 'Innings Break'
  const isLive = selectedMatch?.status === 'Live'
  const savedTossWinnerId = selectedMatch?.toss_winner_team_id || ''
  const savedTossDecision = selectedMatch?.toss_decision || ''
  const hasSavedToss = Boolean(savedTossWinnerId && ['Bat', 'Bowl'].includes(savedTossDecision))

  const battingTeamId = isUpcoming
    ? (tossDecision === 'Bat' ? tossWinnerId : selectedMatch?.team1_id === tossWinnerId ? selectedMatch?.team2_id : selectedMatch?.team1_id)
    : isBreak ? firstInnings?.bowling_team_id : currentInnings?.batting_team_id

  const bowlingTeamId = isUpcoming
    ? (selectedMatch?.team1_id === battingTeamId ? selectedMatch?.team2_id : selectedMatch?.team1_id)
    : isBreak ? firstInnings?.batting_team_id : currentInnings?.bowling_team_id

  const battingPlayers = players.filter((player) => player.team_id === battingTeamId)
  const bowlingPlayers = players.filter((player) => player.team_id === bowlingTeamId)

  const currentDeliveries = currentInnings
    ? deliveries.filter((ball) => ball.innings_id === currentInnings.id)
      .sort((a, b) => Number(a.sequence_no) - Number(b.sequence_no))
    : []

  const latestBall = currentDeliveries[currentDeliveries.length - 1]
  const target = firstInnings ? Number(firstInnings.total_runs || 0) + 1 : 0
  const requiresFielder = ['Caught', 'Run Out', 'Stumped'].includes(wicketType)
  const scoreDisabled = busy || !strikerId || !nonStrikerId || !bowlerId

  useEffect(() => {
    if (!selectedMatchId && sortedMatches.length) {
      const active = sortedMatches.find((match) => ['Live', 'Innings Break'].includes(match.status))
      setSelectedMatchId((active || sortedMatches.find((match) => match.status === 'Upcoming'))?.id || '')
    }
  }, [selectedMatchId, sortedMatches])

  useEffect(() => {
    setStrikerId('')
    setNonStrikerId('')
    setBowlerId('')
    setShowWicket(false)
    setDismissedId('')
    setFielderId('')
    setTossWinnerId(selectedMatch?.toss_winner_team_id || selectedMatch?.team1_id || '')
    setTossDecision(selectedMatch?.toss_decision || 'Bat')
    setTossSaved(Boolean(selectedMatch?.toss_winner_team_id && selectedMatch?.toss_decision))
    showResult('')
  }, [selectedMatchId, selectedMatch?.toss_winner_team_id, selectedMatch?.toss_decision])

  useEffect(() => {
    if (!selectedMatch || !isUpcoming) return
    if (selectedMatch.toss_winner_team_id && selectedMatch.toss_decision) {
      setTossWinnerId(selectedMatch.toss_winner_team_id)
      setTossDecision(selectedMatch.toss_decision)
      setTossSaved(true)
    }
  }, [selectedMatch?.id, selectedMatch?.toss_winner_team_id, selectedMatch?.toss_decision, isUpcoming])

  useEffect(() => { handledSeqRef.current = 0 }, [currentInnings?.id])

  useEffect(() => {
    // jo ball yahin se dali hai uske players pehle hi set ho chuke hain
    if (!latestBall || Number(latestBall.sequence_no) <= handledSeqRef.current) return

    let nextStriker = latestBall.striker_id
    let nextNonStriker = latestBall.non_striker_id

    if (getRunsForStrike(latestBall) % 2 === 1) {
      ;[nextStriker, nextNonStriker] = [nextNonStriker, nextStriker]
    }

    if (latestBall.is_legal && Number(latestBall.ball_number) === 6) {
      ;[nextStriker, nextNonStriker] = [nextNonStriker, nextStriker]
    }

    if (latestBall.wicket_type && latestBall.dismissed_player_id === nextStriker) nextStriker = ''
    if (latestBall.wicket_type && latestBall.dismissed_player_id === nextNonStriker) nextNonStriker = ''

    setStrikerId(nextStriker || '')
    setNonStrikerId(nextNonStriker || '')
    setBowlerId(latestBall.is_legal && Number(latestBall.ball_number) === 6 ? '' : latestBall.bowler_id || '')
  }, [latestBall?.id])

  // chune hue players database me save karo, taaki Live Score par turant dikhen
  useEffect(() => {
    if (!currentInnings?.id || busy || saving || (!strikerId && !nonStrikerId && !bowlerId)) return undefined
    const timer = window.setTimeout(async () => {
      const { error } = await supabase.rpc('cricket_admin_set_live_players', {
        p_token: token,
        p_innings_id: currentInnings.id,
        p_striker_id: strikerId || null,
        p_non_striker_id: nonStrikerId || null,
        p_bowler_id: bowlerId || null,
        p_after_seq: Number(latestBall?.sequence_no || 0),
      })
      if (error) showResult('Unable to save live players: ' + error.message, true)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [currentInnings?.id, strikerId, nonStrikerId, bowlerId, latestBall?.sequence_no, busy, saving])

  useEffect(() => {
    setOversInput(String(selectedMatch?.total_overs || 10))
    setWicketsInput(String(selectedMatch?.total_wickets || 10))
  }, [selectedMatchId, selectedMatch?.total_overs, selectedMatch?.total_wickets])

  const resetPlayers = () => { setStrikerId(''); setNonStrikerId(''); setBowlerId('') }

  async function run(fallback, task) {
    setBusy(true)
    showResult('')
    await queueRef.current // pehle bachi hui balls save hone do
    try { await task() } catch (err) { showResult(err.message || fallback, true) } finally { setBusy(false) }
  }

    async function restartMatch() {
    if (!selectedMatch || !['Live', 'Innings Break', 'Completed', 'Cancelled'].includes(selectedMatch.status) || restartBusy || busy || saving > 0) {
      return
    }

    const confirmed = window.confirm(
      `Are you sure you want to restart Match ${selectedMatch.match_number || ''}?\n\nThis will permanently clear this match's score, innings, deliveries, result and toss details. Other matches will not be affected.`
    )

    if (!confirmed) return

    setRestartBusy(true)
    showResult('')
    try {
      await callRpc(
        'cricket_admin_restart_match',
        {
          p_token: token,
          p_match_id: selectedMatch.id,
        },
        'Unable to restart match.'
      )

      resetPlayers()
      setDismissedId('')
      setFielderId('')
      setShowWicket(false)
      setTossWinnerId(selectedMatch.team1_id || '')
      setTossDecision('Bat')
      setTossSaved(false)

      await onRefreshLive(selectedMatch.id)
      showResult('Match restarted successfully. Status is now Upcoming.')
    } catch (err) {
      showResult(err.message || 'Unable to restart match.', true)
    } finally {
      setRestartBusy(false)
    }
  }

  async function cancelToss() {
    if (!window.confirm(`Match ${selectedMatch.match_number || ''} - remove the toss?`)) return

    await run('Unable to remove toss.', async () => {
      await callRpc('cricket_admin_remove_toss', {
        p_token: token,
        p_match_id: selectedMatch.id,
      }, 'Unable to remove toss.')
      resetPlayers()
      setTossSaved(false)
      await onRefreshLive(selectedMatch.id)
      showResult('Toss removed.')
    })
  }

  function playerSelect(label, value, onChange, list, disabledId = '') {
    return (
      <label className="admin-label">
        {label}
        <select value={value} onChange={(event) => onChange(event.target.value)} className="admin-control">
          <option value="">Select {label}</option>
          {list.filter((player) => player.id !== disabledId).map((player) => (
            <option key={player.id} value={player.id}>{player.player_name}</option>
          ))}
        </select>
      </label>
    )
  }

  const playerSelects = (bowlerLabel) => (
    <>
      {playerSelect('Striker', strikerId, setStrikerId, battingPlayers, nonStrikerId)}
      {playerSelect('Non-Striker', nonStrikerId, setNonStrikerId, battingPlayers, strikerId)}
      {playerSelect(bowlerLabel, bowlerId, setBowlerId, bowlingPlayers)}
    </>
  )

  async function completeToss() {
    if (!selectedMatch || !isUpcoming || !tossWinnerId || !['Bat', 'Bowl'].includes(tossDecision)) {
      return showResult('Select a valid toss winner and decision.', true)
    }

    await run('Unable to save toss.', async () => {
      await callRpc('cricket_admin_complete_toss', {
        p_token: token,
        p_match_id: selectedMatch.id,
        p_toss_winner_team_id: tossWinnerId,
        p_toss_decision: tossDecision,
      }, 'Unable to save toss.')

      setTossSaved(true)
      showResult('Toss completed and saved. You can now select opening players.')
      await onRefreshLive(selectedMatch.id)
    })
  }

  async function startMatch() {
    if (!selectedMatch || !tossSaved || !hasSavedToss || !strikerId || !nonStrikerId || !bowlerId) {
      return showResult('Complete and save the toss first, then select striker, non-striker and bowler.', true)
    }
    if (strikerId === nonStrikerId) return showResult('Striker and non-striker must be different players.', true)
    if (players.find((player) => player.id === strikerId)?.team_id !== battingTeamId ||
        players.find((player) => player.id === nonStrikerId)?.team_id !== battingTeamId ||
        players.find((player) => player.id === bowlerId)?.team_id !== bowlingTeamId) {
      return showResult('Select both batters from the batting team and bowler from the bowling team.', true)
    }

    const overs = Number(oversInput)
    if (!Number.isInteger(overs) || overs < 1) return showResult('Overs must be a positive whole number.', true)

    const wickets = Number(wicketsInput)
    if (!Number.isInteger(wickets) || wickets < 2 || wickets > 10) return showResult('Wickets must be between 2 and 10.', true)

    // Start action ko ek hi primary save request me rakho. Match save hote hi
    // success state dikhao; live data refresh background me chalega.
    const matchId = selectedMatch.id
    setBusy(true)
    showResult('')
    try {
      if (overs !== Number(selectedMatch.total_overs)) {
        await callRpc('cricket_admin_update_match_overs', {
          p_token: token,
          p_match_id: matchId,
          p_total_overs: overs,
        }, 'Unable to update overs.')
      }

      if (wickets !== Number(selectedMatch.total_wickets || 10)) {
        await callRpc('cricket_admin_update_match_wickets', {
          p_token: token,
          p_match_id: matchId,
          p_wickets: wickets,
        }, 'Unable to update wickets.')
      }

      await callRpc('cricket_admin_start_match', {
        p_token: token,
        p_match_id: matchId,
        p_toss_winner_team_id: savedTossWinnerId,
        p_toss_decision: savedTossDecision,
        p_striker_id: strikerId,
        p_non_striker_id: nonStrikerId,
        p_bowler_id: bowlerId,
      }, 'Unable to start match.')

      showResult('Match started successfully.')
      setBusy(false)

      // Refresh ko await nahi karte, taaki start action refresh latency ka wait na kare.
      Promise.resolve(onRefreshLive(matchId)).catch((err) => {
        showResult('Match started, but live screen refresh failed: ' + (err?.message || 'Please refresh.'), true)
      })
    } catch (err) {
      showResult(err.message || 'Unable to start match.', true)
      setBusy(false)
    }
  }

  async function startSecondInnings() {
    if (!selectedMatch || !strikerId || !nonStrikerId || !bowlerId) {
      return showResult('Select second innings striker, non-striker and bowler.', true)
    }
    if (strikerId === nonStrikerId) return showResult('Striker and non-striker must be different players.', true)
    if (players.find((player) => player.id === strikerId)?.team_id !== battingTeamId ||
        players.find((player) => player.id === nonStrikerId)?.team_id !== battingTeamId ||
        players.find((player) => player.id === bowlerId)?.team_id !== bowlingTeamId) {
      return showResult('Select both batters from the batting team and bowler from the bowling team.', true)
    }

    await run('Unable to start second innings.', async () => {
      await callRpc('cricket_admin_start_second_innings', {
        p_token: token,
        p_match_id: selectedMatch.id,
        p_striker_id: strikerId,
        p_non_striker_id: nonStrikerId,
        p_bowler_id: bowlerId,
      }, 'Unable to start second innings.')

      showResult('Second innings started. Target: ' + target)
      await onRefreshLive(selectedMatch.id)
    })
  }

  async function editBall(ball, change) {
    await run('Unable to edit the ball.', async () => {
      await callRpc('cricket_admin_edit_ball', {
        p_token: token,
        p_delivery_id: ball.id,
        p_runs: change.runs,
        p_wicket_type: change.wicket,
        p_dismissed_player_id: change.dismissedId,
        p_fielder_id: change.fielderId,
        p_new_batter_id: change.newBatterId,
      }, 'Unable to edit the ball.')

      const [striker, nonStriker] = applyBallEdit(currentDeliveries, ball.id, change).ends(strikerId, nonStrikerId)
      setStrikerId(striker || '')
      setNonStrikerId(nonStriker || '')
      await onRefreshLive(selectedMatch.id)
      showResult('Ball updated.')
    })
  }

  async function recordBall({ batterRuns = 0, extrasType = 'none', extrasRuns = 0, wicket = null }) {
    if (!currentInnings || !strikerId || !nonStrikerId || !bowlerId) {
      return showResult('Select striker, non-striker and bowler before scoring.', true)
    }
    const wicketLimit = Number(selectedMatch?.total_wickets || 10)
    if (Number(currentInnings.wickets || 0) >= wicketLimit) {
      return showResult('Wicket limit reached. Refresh the match to continue.', true)
    }
    if (strikerId === nonStrikerId) return showResult('Striker and non-striker must be different.', true)
    if (wicket && !dismissedId) return showResult('Select the dismissed batter.', true)
    if (wicket && requiresFielder && !fielderId) return showResult('Select the fielder for this dismissal.', true)

    // galti se double click se 2 ball na chali jayein
    if (Date.now() - lastClickRef.current < 400) return
    if (Number(currentInnings.legal_balls || 0) >= Number(selectedMatch.total_overs) * 6) {
      return showResult('All overs have been bowled.', true)
    }
    lastClickRef.current = Date.now()

    const matchId = selectedMatch.id
    const totalRuns = batterRuns + extrasRuns
    const isLegalBall = extrasType !== 'wide' && extrasType !== 'no_ball'
    const nextLegalBall = Number(currentInnings.legal_balls || 0) + (isLegalBall ? 1 : 0)
    const overComplete = isLegalBall && nextLegalBall % 6 === 0

    let nextStriker = strikerId
    let nextNonStriker = nonStrikerId
    if (getRunsForStrike({ total_runs: totalRuns, extras_type: extrasType }) % 2 === 1) {
      ;[nextStriker, nextNonStriker] = [nextNonStriker, nextStriker]
    }
    if (overComplete) {
      ;[nextStriker, nextNonStriker] = [nextNonStriker, nextStriker]
    }
    if (wicket) {
      if (dismissedId === nextStriker) nextStriker = ''
      if (dismissedId === nextNonStriker) nextNonStriker = ''
    }

    const params = {
      p_token: token,
      p_match_id: matchId,
      p_striker_id: strikerId,
      p_non_striker_id: nonStrikerId,
      p_bowler_id: bowlerId,
      p_batter_runs: batterRuns,
      p_extras_type: extrasType,
      p_extras_runs: extrasRuns,
      p_wicket_type: wicket,
      p_dismissed_player_id: wicket ? dismissedId : null,
      p_fielder_id: wicket && requiresFielder ? fielderId : null,
    }

    // score, batter/bowler figures aur striker ek saath turant dikhao
    const sequenceNo = Number(latestBall?.sequence_no || 0) + 1
    const lastOverDone = latestBall?.is_legal && Number(latestBall.ball_number) === 6
    onBeginWrite(currentInnings.id, {
      runs: totalRuns,
      balls: isLegalBall ? 1 : 0,
      wickets: wicket && wicket !== 'Retired Hurt' ? 1 : 0,
      ball: {
        id: `temp-${Date.now()}`,
        innings_id: currentInnings.id,
        sequence_no: sequenceNo,
        over_number: Number(latestBall?.over_number || 0) + (lastOverDone ? 1 : 0),
        ball_number: (Number(currentInnings.legal_balls || 0) % 6) + 1,
        striker_id: strikerId,
        non_striker_id: nonStrikerId,
        bowler_id: bowlerId,
        batter_runs: batterRuns,
        extras_type: extrasType,
        extras_runs: extrasRuns,
        total_runs: totalRuns,
        is_legal: isLegalBall,
        wicket_type: wicket,
        dismissed_player_id: params.p_dismissed_player_id,
        fielder_id: params.p_fielder_id,
      },
    })
    handledSeqRef.current = sequenceNo
    setWicketRuns(0)
    setStrikerId(nextStriker)
    setNonStrikerId(nextNonStriker)
    if (overComplete) setBowlerId('')
    setShowWicket(false)
    setDismissedId('')
    setFielderId('')
    showResult('')

    queuedRef.current += 1
    setSaving(queuedRef.current)
    const failCount = failRef.current

    queueRef.current = queueRef.current.then(async () => {
      let data
      try {
        // pehle wali ball fail hui ho to aage wali mat bhejo
        if (failCount === failRef.current) {
          data = await callRpc('cricket_admin_record_delivery', params, 'Unable to save delivery.')
        }
      } catch (err) {
        failRef.current += 1
        handledSeqRef.current = 0
        setStrikerId(params.p_striker_id)
        setNonStrikerId(params.p_non_striker_id)
        setBowlerId(params.p_bowler_id)
        showResult((err.message || 'Unable to save delivery.') + ' Check the score and enter the ball again.', true)
      }
      onEndWrite()
      queuedRef.current -= 1
      setSaving(queuedRef.current)

      if (data?.innings_completed) showResult('Innings completed.')
      if (!queuedRef.current) {
        onRefreshLive(matchId) // wait nahi karte, agli ball turant ja sake
      }
    })
  }

  const extraButtons = [
    ['Wide (+1)', 'wide'],
    ['Bye (+1)', 'bye'],
    ['Leg Bye (+1)', 'leg_bye'],
  ]

  return (
    <div className="admin-box">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <h3 style={{ fontSize: 17, margin: 0 }}>Match Toss & Live Scoring</h3>
        <button
          type="button"
          onClick={restartMatch}
          disabled={!selectedMatch || !['Live', 'Innings Break', 'Completed', 'Cancelled'].includes(selectedMatch.status) || restartBusy || saving > 0}
          style={{
            ...dangerButtonStyle,
            padding: '7px 10px',
            fontSize: 11,
            whiteSpace: 'nowrap',
            ...(restartBusy || !selectedMatch || !['Live', 'Innings Break', 'Completed', 'Cancelled'].includes(selectedMatch.status)
              ? disabledButtonStyle : {}),
          }}
        >
          Restart Match
        </button>
      </div>

      <label className="admin-label">
        Select Match
        <select value={selectedMatchId} disabled={saving > 0} onChange={(event) => setSelectedMatchId(event.target.value)} className="admin-control">
          <option value="">Select match</option>
          {sortedMatches.map((match) => {
            const tied = isMatchTied(match, getMatchInnings(innings, match.id))
            return (
            <option key={match.id} value={match.id} style={tied ? tiedBadgeStyle : match.status === 'Completed'
              ? { background: '#e3f4e8', color: '#1d6b3a' }
              : match.status === 'Upcoming'
                ? { background: '#fff', color: '#172033' }
                : { background: '#fde8e8', color: '#a52d2d' }}>
              {tied ? '🟡' : match.status === 'Completed' ? '✅' : match.status === 'Cancelled' ? '⛔' : match.status === 'Upcoming' ? '🕒' : '🔴'} Match {match.match_number || '—'} · {getStageLabel(match) !== 'League' ? `${getStageLabel(match)} · ` : ''}{getTeamName(teams, match.team1_id)} vs {getTeamName(teams, match.team2_id)} · {tied ? 'Match Tied' : match.status}
            </option>
            )
          })}
        </select>
      </label>

      {!selectedMatch && <p style={{ color: '#78849a', fontSize: 12, marginTop: 12 }}>Select a match to manage toss and scoring.</p>}

      {selectedMatch && isUpcoming && (
        <div style={{ marginTop: 18, display: 'grid', gap: 13 }}>
          <h4 style={{ margin: 0 }}>Toss & Starting Players</h4>

          <label className="admin-label">
            Toss Winner
            <select value={tossWinnerId || selectedMatch.team1_id} onChange={(e) => {
              setTossWinnerId(e.target.value)
              setTossSaved(false)
              resetPlayers()
            }} className="admin-control">
              <option value={selectedMatch.team1_id}>{getTeamName(teams, selectedMatch.team1_id)}</option>
              <option value={selectedMatch.team2_id}>{getTeamName(teams, selectedMatch.team2_id)}</option>
            </select>
          </label>

          <label className="admin-label">
            Toss Decision
            <select value={tossDecision} onChange={(e) => {
              setTossDecision(e.target.value)
              setTossSaved(false)
              resetPlayers()
            }} className="admin-control">
              <option value="Bat">Elected to Bat</option>
              <option value="Bowl">Elected to Bowl</option>
            </select>
          </label>

          <p style={{ fontSize: 12, color: '#52627c', margin: 0 }}>
            Batting: <strong>{getTeamName(teams, battingTeamId)}</strong> · Bowling: <strong>{getTeamName(teams, bowlingTeamId)}</strong>
          </p>

          <button type="button" onClick={completeToss} disabled={busy || (tossSaved && hasSavedToss)} className="admin-button">
            {busy ? 'Saving...' : tossSaved && hasSavedToss ? 'Toss Completed ✓' : 'Toss Completed'}
          </button>

          {tossSaved && hasSavedToss && (
            <>
              <p style={{ padding: 12, borderRadius: 8, background: '#edf8f1', color: '#21834c', fontSize: 13, fontWeight: 700, margin: 0 }}>
                {getTossText(selectedMatch, teams)}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
                <label className="admin-label">
                  Overs
                  <input type="number" min="1" step="1" value={oversInput}
                    onChange={(e) => setOversInput(e.target.value)} className="admin-control" />
                </label>
                <label className="admin-label">
                  Wickets
                  <input type="number" min="2" max="10" step="1" value={wicketsInput}
                    onChange={(e) => setWicketsInput(e.target.value)} className="admin-control" />
                </label>
              </div>
              {playerSelects('Opening Bowler')}
              <button type="button" onClick={startMatch} disabled={busy || !strikerId || !nonStrikerId || !bowlerId}
                className="admin-button">
                {busy ? 'Starting...' : 'Start Match'}
              </button>
            </>
          )}
        </div>
      )}

      {selectedMatch && isUpcoming && hasSavedToss && (
        <button type="button" onClick={cancelToss} disabled={busy}
          style={{ ...dangerButtonStyle, width: '100%', marginTop: 12 }}>
          Remove Toss
        </button>
      )}

      {selectedMatch && (isBreak || ['Completed', 'Cancelled'].includes(selectedMatch.status)) && (
        <div style={{ marginTop: 18 }}>
          <LiveScoreBox match={selectedMatch} teams={teams} innings={innings} results={results}
            deliveries={deliveries} players={players} />
        </div>
      )}

      {selectedMatch && isBreak && (
        <div style={{ marginTop: 18, display: 'grid', gap: 13 }}>
          <h4 style={{ margin: 0 }}>Start Second Innings</h4>
          <p style={{ margin: 0, fontSize: 13, color: '#52627c' }}>
            First innings: <strong>{firstInnings?.total_runs}/{firstInnings?.wickets}</strong>
            {' · '}Target: <strong>{target}</strong>
          </p>
          {playerSelects('Opening Bowler')}
          <button type="button" onClick={startSecondInnings} disabled={busy} className="admin-button">
            {busy ? 'Starting...' : 'Start Second Innings'}
          </button>
        </div>
      )}

      {selectedMatch && isLive && currentInnings && (
        <div style={{ marginTop: 18, display: 'grid', gap: 14 }}>
          <div style={scoreBoxStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <h4 style={{ margin: 0, fontSize: 17, color: '#fff' }}>{getTeamName(teams, currentInnings.batting_team_id)}</h4>
              <span style={{ fontSize: 34, fontWeight: 900, color: '#fff' }}>
                {currentInnings.total_runs}/{currentInnings.wickets}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, marginTop: 4, fontSize: 12, color: '#c3d4ea' }}>
              <span>{currentInnings.innings_number === 2 ? `Target: ${target}` : ''}</span>
              <span>Overs: {getOvers(currentInnings.legal_balls)} / {selectedMatch.total_overs}</span>
            </div>
            <PlayerRows balls={currentDeliveries} players={players}
              strikerId={strikerId} nonStrikerId={nonStrikerId} bowlerId={bowlerId} />
            <RecentBalls inningsItem={currentInnings} deliveries={deliveries} />
            {currentInnings.innings_number === 2 && (
              <RunsNeeded target={target} inningsItem={currentInnings} totalOvers={selectedMatch.total_overs} />
            )}
          </div>

          <h4 style={{ margin: 0 }}>Current Players</h4>
          {playerSelects('Bowler')}

          {(!strikerId || !nonStrikerId || !bowlerId) && (
            <p style={{ color: '#a56b00', fontSize: 12, margin: 0 }}>
              Select the missing batter or new bowler to continue scoring.
            </p>
          )}

          <div>
            <h4 style={{ margin: '0 0 9px' }}>Runs</h4>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[0, 1, 2, 3, 4, 6].map((runs) => (
                <button key={runs} type="button" disabled={scoreDisabled}
                  onClick={() => recordBall({ batterRuns: runs })}
                  style={{ ...adminButtonStyle, minWidth: 48 }}>
                  {runs}
                </button>
              ))}
                            {[0, 1, 2, 3, 4, 6].map((runs) => (
                <button key={`nb${runs}`} type="button" disabled={scoreDisabled}
                  onClick={() => recordBall({ batterRuns: runs, extrasType: 'no_ball', extrasRuns: 1 })}
                  style={{ ...adminButtonStyle, minWidth: 48, background: '#a56b00' }}>
                  {runs ? `NB${runs}` : 'NB'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <h4 style={{ margin: '0 0 9px' }}>Extras</h4>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {extraButtons.map(([label, type]) => (
                <button key={type} type="button" disabled={scoreDisabled}
                  onClick={() => recordBall({ extrasType: type, extrasRuns: 1 })}
                  className="admin-button">{label}</button>
              ))}
            </div>

                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
              <select value={noBallRuns} onChange={(e) => setNoBallRuns(e.target.value)} className="admin-control" style={{ width: 130 }}>
                {[0, 1, 2, 3, 4, 6].map((runs) => <option key={runs} value={runs}>Bat runs: {runs}</option>)}
              </select>
              <button type="button" disabled={scoreDisabled}
                onClick={() => recordBall({ batterRuns: Number(noBallRuns), extrasType: 'no_ball', extrasRuns: 1 })}
                className="admin-button">No Ball (+1)</button>
            </div>
          </div>

          <div style={{ padding: 14, border: '1px solid #f0d2d2', borderRadius: 9 }}>
            <button type="button" onClick={() => setShowWicket(!showWicket)} disabled={busy}
              style={{ ...dangerButtonStyle, width: '100%' }}>
              {showWicket ? 'Close Wicket Entry' : 'Wicket'}
            </button>

            {showWicket && (
              <div style={{ display: 'grid', gap: 11, marginTop: 13 }}>
                <label className="admin-label">
                  Wicket Type
                  <select value={wicketType} onChange={(e) => {
                    setWicketType(e.target.value)
                    setFielderId('')
                  }} className="admin-control">
                    {WICKET_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>

                <label className="admin-label">
                  Dismissed Batter
                  <select value={dismissedId} onChange={(e) => setDismissedId(e.target.value)} className="admin-control">
                    <option value="">Select dismissed batter</option>
                    {[
                      { id: strikerId, label: `Striker · ${getPlayerName(players, strikerId)}` },
                      { id: nonStrikerId, label: `Non-Striker · ${getPlayerName(players, nonStrikerId)}` },
                    ].filter((item) => item.id).map((item) => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </select>
                </label>

                {wicketType === 'Run Out' && (
                  <label className="admin-label">
                    Runs completed
                    <select value={wicketRuns} onChange={(e) => setWicketRuns(Number(e.target.value))} className="admin-control">
                      {[0, 1, 2, 3, 4].map((runs) => <option key={runs} value={runs}>{runs}</option>)}
                    </select>
                  </label>
                )}
                {requiresFielder && playerSelect('Fielder', fielderId, setFielderId, bowlingPlayers)}

                <button type="button" onClick={() => recordBall({ wicket: wicketType, batterRuns: wicketType === 'Run Out' ? wicketRuns : 0 })} disabled={scoreDisabled}
                  className="admin-button admin-button-danger">
                  {busy ? 'Saving...' : 'Confirm Wicket'}
                </button>
              </div>
            )}
          </div>

          <BallEditor key={currentInnings.id} balls={currentDeliveries} players={players}
            disabled={busy || saving > 0} onSave={editBall} />

          {latestBall && (
            <p style={{ fontSize: 11, color: '#78849a', margin: 0 }}>
              Last delivery: {latestBall.over_number}.{latestBall.ball_number}
              {' · '}{latestBall.total_runs} run(s)
              {latestBall.wicket_type ? ` · ${latestBall.wicket_type}` : ''}
            </p>
          )}
        </div>
      )}
      {selectedMatch && isMatchFinalForAward(selectedMatch, matchInnings, matchExtras[selectedMatch.id]?.super_over) && (
        <AwardPicker key={`award-${selectedMatch.id}`} token={token} teams={teams}
          awardKey={`match:${selectedMatch.id}`} label="Man of the Match"
          rows={getStatRows(
            deliveries.filter((ball) => matchInnings.some((item) => item.id === ball.innings_id)),
            players.filter((player) => [selectedMatch.team1_id, selectedMatch.team2_id].includes(player.team_id) &&
              deliveries.some((ball) => matchInnings.some((item) => item.id === ball.innings_id) &&
                [ball.striker_id, ball.non_striker_id, ball.bowler_id, ball.fielder_id, ball.dismissed_player_id].includes(player.id))),
            // jeetne wali team ke players upar, phir haari hui team ke
            innings).sort((a, b) => {
              const winnerId = results.find((item) => item.match_id === selectedMatch.id)?.winner_team_id
              return Number(b.teamId === winnerId) - Number(a.teamId === winnerId)
            })} />
      )}

      {selectedMatch && (
        <ExtrasAdmin key={selectedMatch.id} token={token} match={selectedMatch} matchInnings={matchInnings}
          teams={teams} players={players} onRefreshLive={onRefreshLive} />
      )}
            <MessageBox message={message} isError={messageError} style={{ marginTop: 15 }} />
    </div>
  )
}

function PlayoffSettings({ token, season, matches, onRefresh }) {
  const [busy, setBusy] = useState(false)
  const [message, messageError, showResult] = useMessage()
  const matchKey = matches.map((match) => `${match.id}:${match.status}`).join()

  async function sync(format = null) {
    setBusy(true)
    try {
      const data = await callRpc('cricket_admin_playoffs', {
        p_token: token, p_season_id: season.id, p_format: format,
      }, 'Unable to update playoffs.')
      showResult(data?.message || '')
      if (data?.changed) await onRefresh()
    } catch (err) {
      showResult(err.message, true)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { if (season.playoff_format) sync() }, [season.id, season.playoff_format, matchKey])

  return (
    <div className="admin-box">
      <h3 style={{ fontSize: 17, marginBottom: 10 }}>Semi Final Format</h3>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {[[1, '1 Semi Final'], [2, '2 Semi Finals']].map(([value, label]) => (
          <button key={value} type="button" disabled={busy} onClick={() => sync(value)}
            style={{ ...adminButtonStyle, background: season.playoff_format === value ? '#21834c' : '#172d50' }}>
            {label}{season.playoff_format === value ? ' ✓' : ''}
          </button>
        ))}
      </div>
      <p style={{ fontSize: 11, color: '#78849a', lineHeight: 1.6, marginTop: 10 }}>
        1 SF: 2nd vs 3rd · 2 SF: 1st vs 2nd, loser vs 3rd
      </p>
      <MessageBox message={message} isError={messageError} />
    </div>
  )
}

// Admin: chune hue season ka sara data delete
function DeleteSeasonData({ token, seasons, onRefresh }) {
  const [open, setOpen] = useState(false)
  const [seasonId, setSeasonId] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleteBackup, setDeleteBackup] = useState(false)
  const [message, messageError, showMessage] = useMessage()
  const season = seasons.find((item) => String(item.id) === seasonId)

  async function deleteSeason() {
    if (!season || busy) return
    const typed = window.prompt(`All data of "${season.season_name}" will be permanently deleted (teams, players, matches, scores and auction stats). Type DELETE to confirm.`)
    if (typed === null) return
    if (typed.trim() !== 'DELETE') return showMessage('Delete cancelled. Type DELETE exactly.', true)

    setBusy(true)
    showMessage('')
    try {
      await callRpc('cricket_admin_delete_season_with_stats', { p_token: token, p_season_id: seasonId, p_delete_backup: deleteBackup }, 'Unable to delete season data.')
      setSeasonId('')
      setOpen(false)
      await onRefresh()
      showMessage(`${season.season_name} data deleted.`)
    } catch (err) {
      showMessage(err.message || 'Unable to delete season data.', true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="admin-box" style={{ maxWidth: 850, textAlign: 'left', marginTop: 18 }}>
      <button type="button" style={dangerButtonStyle} disabled={busy}
        onClick={() => { setOpen(!open); setSeasonId(''); setDeleteBackup(false); showMessage('') }}>
        {open ? 'Cancel' : 'Delete All Data'}
      </button>
      {open && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <select value={seasonId} onChange={(e) => { setSeasonId(e.target.value); setDeleteBackup(false) }} className="admin-control" disabled={busy}>
            <option value="">Select season</option>
            {seasons.map((item) => <option key={item.id} value={String(item.id)}>{item.season_name}</option>)}
          </select>
          <button type="button" onClick={deleteSeason} disabled={!season || busy}
            style={{ ...dangerButtonStyle, ...(!season || busy ? disabledButtonStyle : {}) }}>
            {busy ? 'Deleting...' : 'Delete Season Data'}
          </button>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 10, width: '100%', padding: '10px 12px', border: '1px solid #e5e7eb', borderRadius: 9, background: '#f7f8fa', color: '#1f2937', textAlign: 'left', boxSizing: 'border-box', cursor: 'pointer' }}>
            <input type="checkbox" checked={deleteBackup} disabled={busy}
              style={{ width: 18, height: 18, minWidth: 18, margin: 0, padding: 0, flex: '0 0 18px' }}
              onChange={(e) => setDeleteBackup(e.target.checked)} />
            Also delete from backup table (test data only)
          </label>
        </div>
      )}
      <MessageBox message={message} isError={messageError} style={{ marginTop: 10 }} />
    </div>
  )
}

function AdminDashboard({ token, activeSeason, seasons, teams, players, matches, innings, results, deliveries, dataReady, onRefresh, onRefreshLive, onBeginWrite, onEndWrite, onLogout }) {
  const [seasonNumberInput, setSeasonNumberInput] = useState('')
  const [savingSeason, setSavingSeason] = useState(false)
  const [importing, setImporting] = useState(false)
  const [teamLock, setTeamLock] = useState(false)
  const [lockLoading, setLockLoading] = useState(true)
  const [lockOverride, setLockOverride] = useState(null)
  const [editingTeamId, setEditingTeamId] = useState(null)
  const [editTeamName, setEditTeamName] = useState('')
  const [editLogoUrl, setEditLogoUrl] = useState('')
  const [logoFile, setLogoFile] = useState(null)
  const [logoPreview, setLogoPreview] = useState('')
  const [savingTeam, setSavingTeam] = useState(false)
  const [addingPlayerTeamId, setAddingPlayerTeamId] = useState(null)
  const [availableAuctionPlayers, setAvailableAuctionPlayers] = useState([])
  const [availablePlayersLoading, setAvailablePlayersLoading] = useState(false)
  const [selectedAuctionPlayerId, setSelectedAuctionPlayerId] = useState('')
  const [newPlayerName, setNewPlayerName] = useState('')
  const [newPlayerPhotoUrl, setNewPlayerPhotoUrl] = useState('')
  const [newPlayerJerseyNumber, setNewPlayerJerseyNumber] = useState('')
  const [savingNewPlayer, setSavingNewPlayer] = useState(false)
  const [manualTeamId, setManualTeamId] = useState(null)
  const [manualPlayer, setManualPlayer] = useState({ name: '', jersey: '', role: '' })
  const [savingManual, setSavingManual] = useState(false)
  const [editingPlayerId, setEditingPlayerId] = useState(null)
  const [editPlayerName, setEditPlayerName] = useState('')
  const [editPlayerJerseyNumber, setEditPlayerJerseyNumber] = useState('')
  const [savingPlayerEdit, setSavingPlayerEdit] = useState(false)
  const [actionLoading, setActionLoading] = useState(false)
  const [message, messageError, showMessage] = useMessage()
  const [matchesPerPair, setMatchesPerPair] = useState('1')
  const [scheduleOvers, setScheduleOvers] = useState('10')
  const [scheduleWickets, setScheduleWickets] = useState('10')
    const [showTeams, setShowTeams] = useState(false)
  const [schedulePreview, setSchedulePreview] = useState(null)
  const [showAddTeam, setShowAddTeam] = useState(false)
  const [newTeamName, setNewTeamName] = useState('')
  const [newTeamLogo, setNewTeamLogo] = useState(null)
  const [addingTeam, setAddingTeam] = useState(false)
  const [generatingSchedule, setGeneratingSchedule] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [restartingSchedule, setRestartingSchedule] = useState(false)

  const ongoingSeason = activeSeason?.status === 'ongoing' ? activeSeason : null
  const seasonNumbers = seasons.map((season) => getSeasonNumber(season.season_name)).filter((number) => number !== null)
  const nextSeasonNumber = seasonNumbers.length ? Math.max(...seasonNumbers) + 1 : 1

  useEffect(() => {
    setSeasonNumberInput(String(
      ongoingSeason ? getSeasonNumber(ongoingSeason.season_name) || nextSeasonNumber : nextSeasonNumber
    ))
  }, [activeSeason?.id, activeSeason?.season_name, nextSeasonNumber])

  const isLocked = lockOverride ?? teamLock
  const controlLocked = isLocked || lockLoading

  // busy flag set karo, message clear karo, task chalao, error par message dikhao
  async function run(setBusy, fallback, task, on = true, off = false) {
    setBusy(on)
    showMessage('')
    try { await task() } catch (err) { showMessage(err.message || fallback, true) } finally { setBusy(off) }
  }

  const checkTeamLock = useCallback(async () => {
    if (!ongoingSeason) {
      setTeamLock(false)
      setLockLoading(false)
      return
    }

    setLockLoading(true)
    try {
      setTeamLock(Boolean(await callRpc('cricket_admin_team_lock', {
        p_token: token,
        p_season_id: ongoingSeason.id,
      })))
    } catch (err) {
      showMessage(err.message || 'Unable to check team management lock.', true)
    } finally {
      setLockLoading(false)
    }
  }, [token, ongoingSeason?.id])

  useEffect(() => { checkTeamLock() }, [checkTeamLock, matches.length])

  async function saveSeason(event) {
    event.preventDefault()
    const number = Number(seasonNumberInput)

    if (!Number.isInteger(number) || number < 1) {
      return showMessage('Please enter a valid positive season number.', true)
    }

    await run(setSavingSeason, 'Unable to save season.', async () => {
      await callRpc('cricket_admin_save_season', {
        p_token: token,
        p_season_id: ongoingSeason?.id || null,
        p_season_number: number,
      }, 'Unable to save season.')
      await onRefresh()
      showMessage(`Season ${number} saved successfully.`)
    })
  }

  async function importAuctionTeams() {
    if (!ongoingSeason) return showMessage('Save a new season number before importing Auction teams.', true)
    if (isLocked) return showMessage('Import is locked. Unlock it first.', true)
    if (!window.confirm('Import all Auction teams and their sold, non-test players? Existing imported records will not be duplicated.')) return

    await run(setImporting, 'Unable to import Auction teams.', async () => {
      const data = await callRpc('cricket_admin_import_teams', {
        p_token: token,
        p_season_id: ongoingSeason.id,
      }, 'Import failed.')
      await onRefresh()

      const teamCount = data?.teams_imported ?? data?.teams
      const playerCount = data?.players_imported ?? data?.players

      showMessage(
        teamCount !== undefined || playerCount !== undefined
          ? `Import completed. Teams: ${teamCount ?? 'Updated'} | Players: ${playerCount ?? 'Updated'}`
          : 'Auction teams and sold players imported successfully.'
      )
      await checkTeamLock()
    })
  }

  function startTeamEdit(team) {
    setEditingTeamId(team.id)
    setEditTeamName(team.team_name || '')
    setEditLogoUrl(team.logo_url || '')
    setLogoFile(null)
    setLogoPreview(team.logo_url || '')
    showMessage('')
  }

  function handleLogoFileChange(event) {
    const file = event.target.files?.[0]
    if (!file) {
      setLogoFile(null)
      setLogoPreview(editLogoUrl || '')
      return
    }

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      event.target.value = ''
      setLogoFile(null)
      setLogoPreview(editLogoUrl || '')
      return showMessage('Logo must be a JPG, PNG or WebP image.', true)
    }
    if (file.size > 5 * 1024 * 1024) {
      event.target.value = ''
      setLogoFile(null)
      setLogoPreview(editLogoUrl || '')
      return showMessage('Logo image must be 5 MB or smaller.', true)
    }

    setLogoFile(file)
    setLogoPreview(URL.createObjectURL(file))
    showMessage('')
  }

  async function saveTeamEdit(event) {
    event.preventDefault()
    if (!editingTeamId) return
    if (!editTeamName.trim()) return showMessage('Team name cannot be empty.', true)

    await run(setSavingTeam, 'Unable to update team.', async () => {
      let logoUrl = editLogoUrl.trim() || null

      if (logoFile) {
        const safeFileName = logoFile.name.replace(/[^a-zA-Z0-9._-]/g, '-')
        const path = `${ongoingSeason.id}/${editingTeamId}/${Date.now()}-${safeFileName}`
        const { error: uploadError } = await supabase.storage
          .from('team-logos')
          .upload(path, logoFile, { upsert: true, contentType: logoFile.type })
        if (uploadError) throw uploadError
        const { data: publicData } = supabase.storage.from('team-logos').getPublicUrl(path)
        logoUrl = publicData.publicUrl
      }

      await callRpc('cricket_admin_edit_team', {
        p_token: token,
        p_team_id: editingTeamId,
        p_team_name: editTeamName.trim(),
        p_logo_url: logoUrl,
      })
      setEditingTeamId(null)
      setLogoFile(null)
      setLogoPreview('')
      await onRefresh()
      showMessage('Team updated successfully.')
    })
  }

  async function openAddPlayer(team) {
    if (controlLocked || !ongoingSeason) return
    setAddingPlayerTeamId(team.id)
    setSelectedAuctionPlayerId('')
    setNewPlayerName('')
    setNewPlayerPhotoUrl('')
    setNewPlayerJerseyNumber('')
    setAvailableAuctionPlayers([])
    setEditingPlayerId(null)
    setAvailablePlayersLoading(true)
    showMessage('')

    try {
      const data = await callRpc('cricket_admin_available_players', {
        p_token: token,
        p_season_id: ongoingSeason.id,
      }, 'Unable to load available Auction players.')
      setAvailableAuctionPlayers(data?.players || [])
    } catch (err) {
      showMessage(err.message || 'Unable to load available Auction players.', true)
    } finally {
      setAvailablePlayersLoading(false)
    }
  }

  function selectAuctionPlayer(playerId) {
    setSelectedAuctionPlayerId(playerId)
    const player = availableAuctionPlayers.find((item) => item.id === playerId)
    setNewPlayerName(player?.name || '')
    setNewPlayerPhotoUrl(player?.photo_url || '')
    setNewPlayerJerseyNumber(player?.jersey_number || '')
  }

  async function saveNewPlayer(event) {
    event.preventDefault()
    if (!addingPlayerTeamId || !selectedAuctionPlayerId) {
      return showMessage('Select an available Auction player.', true)
    }
    if (!newPlayerName.trim()) return showMessage('Player name cannot be empty.', true)

    await run(setSavingNewPlayer, 'Unable to add player.', async () => {
      await callRpc('cricket_admin_add_player', {
        p_token: token,
        p_season_id: ongoingSeason.id,
        p_team_id: addingPlayerTeamId,
        p_source_player_id: selectedAuctionPlayerId,
        p_player_name: newPlayerName.trim(),
        p_photo_url: newPlayerPhotoUrl || null,
        p_jersey_number: newPlayerJerseyNumber.trim() || null,
      }, 'Unable to add player.')

      setAddingPlayerTeamId(null)
      setSelectedAuctionPlayerId('')
      await onRefresh()
      showMessage('Player added to team successfully.')
    })
  }

  async function saveManualPlayer(event) {
    event.preventDefault()
    if (!manualPlayer.name.trim()) return showMessage('Player name cannot be empty.', true)

    await run(setSavingManual, 'Unable to add player.', async () => {
      await callRpc('cricket_admin_add_manual_player', {
        p_token: token,
        p_season_id: ongoingSeason.id,
        p_team_id: manualTeamId,
        p_player_name: manualPlayer.name.trim(),
        p_jersey_number: manualPlayer.jersey.trim() || null,
        p_player_role: manualPlayer.role || null,
      }, 'Unable to add player.')

      setManualTeamId(null)
      await onRefresh()
      showMessage('Player added to team successfully.')
    })
  }

  function startPlayerEdit(player) {
    setEditingPlayerId(player.id)
    setEditPlayerName(player.player_name || '')
    setEditPlayerJerseyNumber(player.jersey_number || '')
    setAddingPlayerTeamId(null)
    showMessage('')
  }

  async function savePlayerEdit(event) {
    event.preventDefault()
    if (!editingPlayerId) return
    if (!editPlayerName.trim()) return showMessage('Player name cannot be empty.', true)

    await run(setSavingPlayerEdit, 'Unable to update player.', async () => {
      await callRpc('cricket_admin_edit_player', {
        p_token: token,
        p_player_id: editingPlayerId,
        p_player_name: editPlayerName.trim(),
        p_jersey_number: editPlayerJerseyNumber.trim() || null,
      }, 'Unable to update player.')

      setEditingPlayerId(null)
      await onRefresh()
      showMessage('Player updated successfully.')
    })
  }

  async function deleteTeam(team) {
    if (isLocked || actionLoading) return

    const usedInMatch = matches.some((match) => match.team1_id === team.id || match.team2_id === team.id)
    if (usedInMatch) return showMessage('This team is already linked to a match. It cannot be deleted.', true)
    if (!window.confirm(`Delete "${team.team_name}" and all its imported players?`)) return

    await run(setActionLoading, 'Unable to delete team.', async () => {
      await callRpc('cricket_admin_delete_team', { p_token: token, p_team_id: team.id })
      await onRefresh()
      showMessage(`${team.team_name} deleted successfully.`)
    })
  }

  async function deleteAllTeams() {
    if (!ongoingSeason || isLocked || actionLoading) return
    if (!teams.length) return showMessage('There are no imported teams to delete.', true)
    if (!window.confirm(`Delete ALL ${teams.length} imported teams and their associated players?${matches.length ? ' This season already has matches, so match data may also be affected.' : ''} This cannot be undone.`)) return

    await run(setActionLoading, 'Unable to delete all teams.', async () => {
      await callRpc('cricket_admin_delete_all_teams', { p_token: token, p_season_id: ongoingSeason.id })
      setEditingTeamId(null)
      setAddingPlayerTeamId(null)
      setEditingPlayerId(null)
      setSchedulePreview(null)
      await onRefresh()
      showMessage('All imported teams and their players have been deleted.')
    })
  }

  function createSchedulePreview() {
    showMessage('')
    setSchedulePreview(null)

    if (!ongoingSeason) return showMessage('Create or select an ongoing season first.', true)
    if (teams.length < 2) return showMessage('Import at least two teams before generating a schedule.', true)

    const wickets = Number(scheduleWickets)
    const overs = Number(scheduleOvers)
    if (!Number.isInteger(wickets) || wickets < 2 || wickets > 10) {
      return showMessage('Wickets must be between 2 and 10.', true)
    }
    if (!Number.isInteger(overs) || overs < 1) {
      return showMessage('Overs must be a positive whole number.', true)
    }
    const count = Number(matchesPerPair)
    if (!Number.isInteger(count) || count < 1) return showMessage('Enter a valid positive number of matches per team pair.', true)

    setGeneratingSchedule(true)
    try {
      const result = generateBalancedSchedule(teams, matches, count)
      if (!result.fixtures.length) {
        return showMessage(`Every team pair has already played ${count} or more League match(es).`, true)
      }

      setSchedulePreview({ fixtures: result.fixtures, warnings: result.warnings, matchesPerPair: count })
    } catch (err) {
      showMessage(err.message || 'Unable to generate schedule preview.', true)
    } finally {
      setGeneratingSchedule(false)
    }
  }

  async function restartSchedule() {
    if (!ongoingSeason || restartingSchedule || savingSchedule) return
    if (!window.confirm(
      'Reset the entire League schedule?\n\nAll League fixtures and their scores, results, tosses and match extras will be permanently deleted. Teams and players will remain. You can then generate a new schedule with different matches per pair, overs and wickets.'
    )) return

    setRestartingSchedule(true)
    showMessage('')
    try {
      const result = await callRpc('cricket_admin_reset_league_schedule', {
        p_token: token,
        p_season_id: ongoingSeason.id,
      }, 'Unable to reset League schedule.')
      setSchedulePreview(null)
      await onRefresh()
      showMessage(`League schedule reset. ${result?.matches_deleted ?? 0} fixtures removed. Set the new rules and select Schedule Teams.`)
    } catch (err) {
      showMessage(err.message || 'Unable to reset League schedule.', true)
    } finally {
      setRestartingSchedule(false)
    }
  }

  async function confirmCreateSchedule() {
    if (!schedulePreview || !ongoingSeason || savingSchedule || restartingSchedule) return
    const wickets = Number(scheduleWickets)
    const overs = Number(scheduleOvers)
    if (!Number.isInteger(wickets) || wickets < 2 || wickets > 10 ||
        !Number.isInteger(overs) || overs < 1) {
      return showMessage('Enter valid overs and wickets (2–10).', true)
    }
    if (!window.confirm(`Create ${schedulePreview.fixtures.length} League matches for ${ongoingSeason.season_name}? Existing matches will be preserved.`)) return

    await run(setSavingSchedule, 'Unable to create schedule.', async () => {
      const data = await callRpc('cricket_admin_create_schedule_with_rules', {
        p_token: token,
        p_season_id: ongoingSeason.id,
        p_matches_per_pair: schedulePreview.matchesPerPair,
        p_overs: Number(scheduleOvers),
        p_wickets: Number(scheduleWickets),
        p_fixtures: schedulePreview.fixtures.map((fixture) => ({
          team1_id: fixture.team1_id,
          team2_id: fixture.team2_id,
        })),
      }, 'Schedule creation failed.')

      setSchedulePreview(null)
      await onRefresh()
      showMessage(`${data?.matches_created ?? schedulePreview.fixtures.length} League matches created successfully.`)
    })
  }

  async function addTeam(event) {
    event.preventDefault()
    if (controlLocked || !ongoingSeason) return
    const name = newTeamName.trim()
    if (!name) return showMessage('Team name cannot be empty.', true)
    if (newTeamLogo && (!['image/jpeg', 'image/png', 'image/webp'].includes(newTeamLogo.type) || newTeamLogo.size > 5 * 1024 * 1024)) {
      return showMessage('Logo must be a JPG, PNG or WebP image up to 5 MB.', true)
    }

    await run(setAddingTeam, 'Unable to add team.', async () => {
      const teamId = await callRpc('cricket_admin_add_team', {
        p_token: token,
        p_season_id: ongoingSeason.id,
        p_team_name: name,
      }, 'Unable to add team.')

      // team ban chuki hai, logo fail ho to bhi team rahegi
      let logoError = ''
      if (newTeamLogo) {
        try {
          const safeFileName = newTeamLogo.name.replace(/[^a-zA-Z0-9._-]/g, '-')
          const path = `${ongoingSeason.id}/${teamId}/${Date.now()}-${safeFileName}`
          const { error: uploadError } = await supabase.storage
            .from('team-logos')
            .upload(path, newTeamLogo, { upsert: true, contentType: newTeamLogo.type })
          if (uploadError) throw uploadError
          const { data: publicData } = supabase.storage.from('team-logos').getPublicUrl(path)
          await callRpc('cricket_admin_edit_team', {
            p_token: token,
            p_team_id: teamId,
            p_team_name: name,
            p_logo_url: publicData.publicUrl,
          })
        } catch (err) {
          logoError = err.message
        }
      }

      setShowAddTeam(false)
      setNewTeamName('')
      setNewTeamLogo(null)
      await onRefresh()
      showMessage(logoError ? `Team added, but logo was not saved: ${logoError}` : 'Team added successfully.', Boolean(logoError))
    })
  }

  const allDeleteBlocked = controlLocked || teams.length === 0
  const lastMatchNumber = matches.reduce((max, item) => Math.max(max, Number(item.match_number || 0)), 0)

  return (
    <section className="content-section admin-panel-section">
      <div className="section-heading">
        <h2>Admin Panel</h2>
        <strong style={{ flex: 1, textAlign: 'center', color: '#172d50', fontSize: 14 }}>✓ Welcome, Admin</strong>
        <button className="admin-logout-button" onClick={onLogout}>Logout</button>
      </div>

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: 18, textAlign: 'left' }}>
        <form onSubmit={saveSeason}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input type="number" min="1" step="1" value={seasonNumberInput} aria-label="Season Number"
              onChange={(e) => setSeasonNumberInput(e.target.value)}
              className="admin-control" style={{ width: 90 }} required />
            <button type="submit" className="admin-button" disabled={savingSeason}>
              {savingSeason ? 'Saving...' : ongoingSeason ? 'Save Season' : 'Create Season'}
            </button>
          </div>
          <p style={{ color: '#78849a', fontSize: 11, marginTop: 6 }}>Set the season number.</p>
        </form>

        <div>
          <button type="button" onClick={importAuctionTeams} disabled={!ongoingSeason || controlLocked || importing}
            style={{ ...adminButtonStyle, minHeight: 40, ...(controlLocked || !ongoingSeason ? disabledButtonStyle : {}) }}>
            {importing ? 'Importing...' : 'Import Auction Teams & Players'}
          </button>
          <p style={{ color: '#78849a', fontSize: 11, marginTop: 6 }}>Import teams and sold players.</p>
        </div>
                <button type="button" onClick={() => setShowTeams(!showTeams)}
          style={{ ...adminButtonStyle, minHeight: 40, marginLeft: 'auto' }}>
          {showTeams ? 'Back' : 'Schedule & Teams'}
        </button>
      </div>

      <div className="admin-dashboard-card" style={{ maxWidth: 850, textAlign: 'left', padding: 25 }}>
            <div style={{ display: showTeams ? 'none' : 'block' }}>
        {dataReady ? <AdminScoring
          results={results}
          token={token}
          teams={teams}
          players={players}
          matches={matches}
          innings={innings}
          deliveries={deliveries}
          onRefreshLive={onRefreshLive}
          onBeginWrite={onBeginWrite}
          onEndWrite={onEndWrite}
        /> : <div className="empty-state">Loading match deliveries...</div>}

        </div>

        <div style={{ display: showTeams ? 'block' : 'none' }}>
        <div className="admin-box">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
            <h3 style={{ fontSize: 17, margin: 0 }}>League Schedule Generator</h3>
            <button type="button" onClick={restartSchedule}
              disabled={!ongoingSeason || restartingSchedule || savingSchedule || actionLoading}
              style={{ ...adminButtonStyle, ...(!ongoingSeason || restartingSchedule || savingSchedule || actionLoading ? disabledButtonStyle : {}) }}>
              {restartingSchedule ? 'Restarting...' : 'Restart Schedule'}
            </button>
          </div>
          <p style={{ fontSize: 12, color: '#78849a', lineHeight: 1.6 }}>
            Set how many times each pair plays.
          </p>

          <div style={{ display: 'flex', gap: 10, alignItems: 'end', flexWrap: 'wrap', marginTop: 14 }}>
            <label style={{ display: 'grid', gap: 7, fontSize: 12, fontWeight: 700 }}>
              Matches per team pair
              <input type="number" min="1" step="1" value={matchesPerPair}
                onChange={(e) => { setMatchesPerPair(e.target.value); setSchedulePreview(null) }}
                className="admin-control" style={{ width: 170 }} disabled={!ongoingSeason || teams.length < 2} />
            </label>
            <label style={{ display: 'grid', gap: 7, fontSize: 12, fontWeight: 700 }}>
              Overs
              <input type="number" min="1" step="1" value={scheduleOvers}
                onChange={(e) => { setScheduleOvers(e.target.value); setSchedulePreview(null) }}
                className="admin-control" style={{ width: 80 }} disabled={!ongoingSeason || teams.length < 2} />
            </label>
            <label style={{ display: 'grid', gap: 7, fontSize: 12, fontWeight: 700 }}>
              Wickets
              <input type="number" min="2" max="10" step="1" value={scheduleWickets}
                onChange={(e) => { setScheduleWickets(e.target.value); setSchedulePreview(null) }}
                className="admin-control" style={{ width: 80 }} disabled={!ongoingSeason || teams.length < 2} />
            </label>
            <button type="button" onClick={createSchedulePreview}
              disabled={!ongoingSeason || teams.length < 2 || generatingSchedule || savingSchedule}
              style={{ ...adminButtonStyle, ...(!ongoingSeason || teams.length < 2 ? disabledButtonStyle : {}) }}>
              {generatingSchedule ? 'Generating...' : 'Schedule Teams'}
            </button>
          </div>

          <p style={{ fontSize: 11, color: '#78849a', lineHeight: 1.6, marginTop: 10 }}>
            New matches start with 10 overs.
          </p>

          {teams.length < 2 && <p style={{ color: '#a56b00', fontSize: 12, marginTop: 10 }}>Import at least two teams to generate a schedule.</p>}

          {schedulePreview && (
            <div style={{ marginTop: 18, padding: 14, border: '1px solid #dce3ed', borderRadius: 10, background: '#f8fafc' }}>
              <h4 style={{ fontSize: 14, color: '#172d50', marginBottom: 8 }}>Schedule Preview</h4>
              <p style={{ fontSize: 12, color: '#52627c', marginBottom: 12 }}>
                {schedulePreview.fixtures.length} new matches · {schedulePreview.matchesPerPair} matches per team pair
              </p>

              {schedulePreview.warnings.length > 0 ? (
                <div style={{ padding: 11, background: '#fff5e5', color: '#925d00', borderRadius: 8, fontSize: 11, lineHeight: 1.6, marginBottom: 12 }}>
                  <strong>Rest warning:</strong> Consecutive appearances could not be avoided in {schedulePreview.warnings.length} fixture(s).
                  {schedulePreview.warnings.map((warning, index) => (
                    <div key={`${warning.matchNumber}-${index}`}>
                      Preview match {warning.matchNumber}: {warning.teams.join(', ')} also played the previous match.
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ padding: 10, background: '#edf8f1', color: '#21834c', borderRadius: 8, fontSize: 11, marginBottom: 12 }}>
                  No team is scheduled in consecutive fixtures in this preview.
                </div>
              )}

              <div style={{ display: 'grid', gap: 7 }}>
                {schedulePreview.fixtures.map((fixture, index) => (
                  <div key={`${fixture.team1_id}-${fixture.team2_id}-${index}`}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 12px', border: '1px solid #e3e9f1', borderRadius: 7, background: '#fff', fontSize: 12 }}>
                    <span style={{ color: '#78849a', minWidth: 75 }}>Match {lastMatchNumber + index + 1}</span>
                    <strong style={{ flex: 1, textAlign: 'center', color: '#172d50' }}>
                      {getTeamName(teams, fixture.team1_id)} vs {getTeamName(teams, fixture.team2_id)}
                    </strong>
                    <span style={{ color: '#78849a', fontSize: 10 }}>{fixture.consecutive ? 'Rest warning' : 'League'}</span>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 15 }}>
                <button type="button" onClick={confirmCreateSchedule} disabled={savingSchedule} className="admin-button">
                  {savingSchedule ? 'Creating Schedule...' : 'Confirm & Create Schedule'}
                </button>
                <button type="button" onClick={() => setSchedulePreview(null)} disabled={savingSchedule}
                  style={{ ...adminButtonStyle, background: '#64748b' }}>Cancel Preview</button>
              </div>
            </div>
          )}
        </div>

                  {ongoingSeason && <PlayoffSettings token={token} season={ongoingSeason} matches={matches} onRefresh={onRefresh} />}
          {activeSeason && (
            <div className="admin-box">
              <AwardPicker key={activeSeason.id} token={token} teams={teams} rows={getStatRows(deliveries, players, innings)}
                awardKey={`series:${activeSeason.id}`} label="Player of the Series" />
            </div>
          )}
        </div>

        {showTeams && (
        <div className="admin-box">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <h3 style={{ fontSize: 17, margin: 0 }}>Imported Teams</h3>
              <p style={{ fontSize: 12, color: '#78849a', marginTop: 6 }}>{teams.length} teams · {players.length} players</p>
            </div>
            <button type="button" className="admin-button" onClick={() => setShowAddTeam(!showAddTeam)}
              disabled={controlLocked || !ongoingSeason}
              style={controlLocked || !ongoingSeason ? disabledButtonStyle : undefined}>
              {showAddTeam ? 'Cancel' : 'Add Team'}
            </button>
            <button onClick={deleteAllTeams} disabled={allDeleteBlocked || actionLoading}
              style={{ ...dangerButtonStyle, ...(allDeleteBlocked ? disabledButtonStyle : {}) }}>
              {actionLoading ? 'Please wait...' : 'Delete All Teams'}
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 15, padding: 12, borderRadius: 8, background: isLocked ? '#fff1f1' : '#edf8f1', color: isLocked ? '#a52d2d' : '#21834c', fontSize: 12, fontWeight: 700 }}>
            <span>{lockLoading ? 'Checking lock status...' : isLocked ? 'Team management is locked.' : 'Team management is unlocked.'}</span>
            <button type="button" className="admin-button" disabled={lockLoading} onClick={() => setLockOverride(!isLocked)}>
              {isLocked ? 'Unlock' : 'Lock'}
            </button>
          </div>

          {showAddTeam && !controlLocked && (
            <form onSubmit={addTeam} style={{ display: 'grid', gap: 10, marginTop: 15, padding: 13, background: '#f4f6fa', borderRadius: 8 }}>
              <label style={{ fontSize: 11, fontWeight: 700 }}>
                Team Name
                <input type="text" value={newTeamName} onChange={(e) => setNewTeamName(e.target.value)}
                  className="admin-control" disabled={addingTeam} />
              </label>
              <label style={{ fontSize: 11, fontWeight: 700 }}>
                Team Logo (optional)
                <input type="file" accept="image/jpeg,image/png,image/webp" disabled={addingTeam}
                  onChange={(e) => setNewTeamLogo(e.target.files?.[0] || null)} className="admin-control" />
              </label>
              <button type="submit" className="admin-button" disabled={addingTeam || !newTeamName.trim()}>
                {addingTeam ? 'Saving...' : 'Save Team'}
              </button>
            </form>
          )}

          {matches.length > 0 && !isLocked && (
            <p style={{ color: '#9a6500', fontSize: 11, marginTop: 10 }}>
              Individual teams already used in a scheduled match cannot be deleted.
            </p>
          )}

          {teams.length === 0 ? (
            <div className="empty-state" style={{ marginTop: 15 }}>No teams imported yet.</div>
          ) : (
            <div style={{ display: 'grid', gap: 14, marginTop: 16 }}>
              {teams.map((team) => {
                const teamPlayers = players.filter((player) => player.team_id === team.id)
                const teamUsedInMatch = matches.some((match) => match.team1_id === team.id || match.team2_id === team.id)
                const isEditing = editingTeamId === team.id

                return (
                  <div key={team.id} style={{ padding: 15, border: '1px solid #e3e9f1', borderRadius: 10, background: '#fff' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                      {team.logo_url
                        ? <img src={team.logo_url} alt={team.team_name} style={{ width: 48, height: 48, objectFit: 'contain', borderRadius: 8 }} />
                        : <div className="team-placeholder" style={{ width: 48, height: 48, margin: 0, fontSize: 22 }}>🏏</div>}
                      <div style={{ flex: 1, minWidth: 150 }}>
                        <strong style={{ color: '#172d50', fontSize: 14 }}>{team.team_name}</strong>
                        <p style={{ color: '#78849a', fontSize: 11, margin: '5px 0 0' }}>{teamPlayers.length} players</p>
                      </div>
                      <button type="button" onClick={() => isEditing ? setEditingTeamId(null) : startTeamEdit(team)}
                        disabled={controlLocked} style={{ ...adminButtonStyle, ...(controlLocked ? disabledButtonStyle : {}) }}>
                        {isEditing ? 'Cancel Edit' : 'Edit Team'}
                      </button>
                      <button type="button" onClick={() => deleteTeam(team)}
                        disabled={controlLocked || teamUsedInMatch || actionLoading}
                        style={{ ...dangerButtonStyle, ...(controlLocked || teamUsedInMatch ? disabledButtonStyle : {}) }}>
                        Delete
                      </button>
                    </div>

                    {isEditing && (
                      <form onSubmit={saveTeamEdit} style={{ display: 'grid', gap: 10, marginTop: 15, padding: 13, background: '#f4f6fa', borderRadius: 8 }}>
                        <label style={{ fontSize: 11, fontWeight: 700 }}>
                          Team Name
                          <input value={editTeamName} onChange={(e) => setEditTeamName(e.target.value)}
                            className="admin-control" style={{ marginTop: 6 }} required />
                        </label>
                        <label style={{ fontSize: 11, fontWeight: 700 }}>
                          Team Logo Photo (JPG, PNG, WebP · Max 5 MB)
                          <input type="file" accept="image/jpeg,image/png,image/webp"
                            onChange={handleLogoFileChange}
                            className="admin-control" style={{ marginTop: 6 }} />
                        </label>
                        {logoPreview && (
                          <img src={logoPreview} alt="Team logo preview"
                            style={{ width: 90, height: 90, objectFit: 'contain', borderRadius: 8, background: '#fff', padding: 5 }} />
                        )}
                        <button type="submit" className="admin-button" disabled={savingTeam || controlLocked}>
                          {savingTeam ? 'Saving...' : 'Save Team Changes'}
                        </button>
                      </form>
                    )}

                    <div style={{ marginTop: 13, borderTop: '1px solid #edf0f4', paddingTop: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 11, color: '#52627c' }}>Imported Players</strong>
                        <button type="button" onClick={() => addingPlayerTeamId === team.id ? setAddingPlayerTeamId(null) : openAddPlayer(team)}
                          disabled={controlLocked || savingNewPlayer}
                          style={{ ...adminButtonStyle, padding: '7px 10px', ...(controlLocked ? disabledButtonStyle : {}) }}>
                          {addingPlayerTeamId === team.id ? 'Cancel Add' : 'Add Player'}
                        </button>
                      </div>

                      <button type="button" disabled={controlLocked || savingManual}
                        onClick={() => {
                          setManualPlayer({ name: '', jersey: '', role: '' })
                          setManualTeamId(manualTeamId === team.id ? null : team.id)
                        }}
                        style={{ ...adminButtonStyle, marginTop: 8, padding: '7px 10px', ...(controlLocked ? disabledButtonStyle : {}) }}>
                        {manualTeamId === team.id ? 'Cancel Manual Add' : 'Add Manual Player'}
                      </button>

                      {manualTeamId === team.id && (
                        <form onSubmit={saveManualPlayer} style={{ display: 'grid', gap: 9, marginTop: 12, padding: 12, background: '#f4f6fa', borderRadius: 8 }}>
                          <label className="admin-label">
                            Player Name
                            <input value={manualPlayer.name} className="admin-control" required
                              onChange={(e) => setManualPlayer({ ...manualPlayer, name: e.target.value })} />
                          </label>
                          <label className="admin-label">
                            Jersey Number
                            <input value={manualPlayer.jersey} className="admin-control"
                              onChange={(e) => setManualPlayer({ ...manualPlayer, jersey: e.target.value })} />
                          </label>
                          <label className="admin-label">
                            Role
                            <select value={manualPlayer.role} className="admin-control" required
                              onChange={(e) => setManualPlayer({ ...manualPlayer, role: e.target.value })}>
                              <option value="">Select role</option>
                              {['Batter', 'Bowler', 'All-Rounder', 'Wicket Keeper'].map((role) => (
                                <option key={role} value={role}>{role}</option>
                              ))}
                            </select>
                          </label>
                          <button type="submit" className="admin-button" disabled={savingManual || controlLocked}>
                            {savingManual ? 'Adding...' : 'Save Manual Player'}
                          </button>
                        </form>
                      )}

                      {addingPlayerTeamId === team.id && (
                        <form onSubmit={saveNewPlayer} style={{ display: 'grid', gap: 9, marginTop: 12, padding: 12, background: '#f4f6fa', borderRadius: 8 }}>
                          <label className="admin-label">
                            Available Auction Player
                            <select value={selectedAuctionPlayerId} onChange={(e) => selectAuctionPlayer(e.target.value)}
                              className="admin-control" disabled={availablePlayersLoading || savingNewPlayer} required>
                              <option value="">{availablePlayersLoading ? 'Loading players...' : 'Select sold player'}</option>
                              {availableAuctionPlayers.map((player) => (
                                <option key={player.id} value={player.id}>
                                  {player.registration_no ? `${player.registration_no} · ` : ''}{player.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          {!availablePlayersLoading && availableAuctionPlayers.length === 0 && (
                            <p style={{ fontSize: 11, color: '#78849a', margin: 0 }}>No unassigned sold Auction players available.</p>
                          )}
                          {selectedAuctionPlayerId && (
                            <>
                              {newPlayerPhotoUrl && <img src={newPlayerPhotoUrl} alt={newPlayerName}
                                style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: 8 }} />}
                              <label className="admin-label">
                                Player Name
                                <input value={newPlayerName} onChange={(e) => setNewPlayerName(e.target.value)}
                                  className="admin-control" required />
                              </label>
                              <label className="admin-label">
                                Jersey Number
                                <input value={newPlayerJerseyNumber} onChange={(e) => setNewPlayerJerseyNumber(e.target.value)}
                                  className="admin-control" />
                              </label>
                              <button type="submit" className="admin-button"
                                disabled={savingNewPlayer || controlLocked || !selectedAuctionPlayerId}>
                                {savingNewPlayer ? 'Adding...' : 'Add Player to Team'}
                              </button>
                            </>
                          )}
                        </form>
                      )}

                      {teamPlayers.length === 0 ? (
                        <p style={{ fontSize: 11, color: '#78849a' }}>No sold players imported for this team.</p>
                      ) : (
                        <div style={{ display: 'grid', gap: 7, marginTop: 9 }}>
                          {teamPlayers.map((player) => (
                            <div key={player.id} style={{ padding: '8px 0', borderBottom: '1px solid #edf0f4' }}>
                              {editingPlayerId === player.id ? (
                                <form onSubmit={savePlayerEdit} style={{ display: 'grid', gap: 8 }}>
                                  <label className="admin-label">
                                    Player Name
                                    <input value={editPlayerName} onChange={(e) => setEditPlayerName(e.target.value)}
                                      className="admin-control" required />
                                  </label>
                                  <label className="admin-label">
                                    Jersey Number
                                    <input value={editPlayerJerseyNumber} onChange={(e) => setEditPlayerJerseyNumber(e.target.value)}
                                      className="admin-control" />
                                  </label>
                                  <div style={{ display: 'flex', gap: 8 }}>
                                    <button type="submit" className="admin-button"
                                      disabled={savingPlayerEdit || controlLocked}>
                                      {savingPlayerEdit ? 'Saving...' : 'Save Player'}
                                    </button>
                                    <button type="button" onClick={() => setEditingPlayerId(null)}
                                      style={{ ...adminButtonStyle, background: '#64748b' }}>Cancel</button>
                                  </div>
                                </form>
                              ) : (
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: '#34435b' }}>
                                  <span>{player.jersey_number ? `#${player.jersey_number} ` : ''}{player.player_name}
                                    <span style={{ color: '#78849a', fontSize: 11, marginLeft: 8 }}>{player.player_role || ''}</span>
                                  </span>
                                  <button type="button" onClick={() => startPlayerEdit(player)}
                                    disabled={controlLocked || savingPlayerEdit}
                                    style={{ ...adminButtonStyle, padding: '6px 9px', ...(controlLocked ? disabledButtonStyle : {}) }}>
                                    Edit Player
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        )}
        <MessageBox message={message} isError={messageError} style={{ marginTop: 18, padding: 12, lineHeight: 1.5 }} />
      </div>
      {showTeams && <DeleteSeasonData token={token} seasons={seasons} onRefresh={onRefresh} />}
    </section>
  )
}

const REALTIME_TABLES = [
  'cricket_seasons', 'cricket_season_teams', 'cricket_matches', 'cricket_innings',
  'cricket_deliveries', 'cricket_match_results', 'cricket_points_table',
]

const DATA_CACHE_KEY = 'tpl_cricket_data_cache'

const readDataCache = () => {
  try { return JSON.parse(localStorage.getItem(DATA_CACHE_KEY)) || {} } catch { return {} }
}

const borderStyles = `
.site-header .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
.site-header .brand-logo {
  width: 56px !important; height: 56px !important; flex: 0 0 56px;
  padding: 0 !important; overflow: hidden; border-radius: 14px !important;
  background: #000 !important; border: 1px solid rgba(255, 255, 255, .2) !important;
  box-shadow: 0 2px 8px rgba(0, 0, 0, .3) !important;
}
.site-header .brand-logo img {
  display: block; width: 100% !important; height: 100% !important;
  object-fit: contain; object-position: center;
}
.site-header .brand { max-width: 100%; }
.site-header .brand h3 {
  flex: 1 1 auto; min-width: 0; margin: 0; max-width: none !important;
  white-space: normal !important; overflow: visible !important; text-overflow: clip !important;
  overflow-wrap: anywhere; line-height: 1.3; font-size: clamp(15px, 4.2vw, 20px) !important;
}
.app input[type="checkbox"], .app input[type="radio"] {
  width: 18px; height: 18px; min-width: 18px; margin: 0; padding: 0; flex: 0 0 auto;
}
.content-section, .admin-panel-section, .match-details-page {
  border: 1px solid rgba(100, 116, 139, .35);
  border-radius: 16px;
  padding: clamp(12px, 2.5vw, 24px);
  margin-bottom: 20px;
  box-sizing: border-box;
  box-shadow: 0 4px 16px rgba(15, 23, 42, .08);
}
.admin-box, .match-card, .team-card, .innings-scorecard, .innings-summary,
.recent-balls-section, .empty-state, .admin-login-card, .table-wrapper {
  border: 1px solid rgba(100, 116, 139, .4);
  border-radius: 12px;
  box-sizing: border-box;
}
.admin-box, .innings-scorecard, .recent-balls-section, .empty-state { padding: 14px; }
.innings-scorecard { background: #fff !important; color: #1f2937 !important; }
.innings-scorecard .innings-heading, .innings-scorecard th {
  background: #f3f4f6 !important; color: #1f2937 !important;
}
.innings-scorecard .innings-heading * { color: #1f2937 !important; }
.innings-scorecard td { background: #fff !important; color: #1f2937 !important; border-bottom: 1px solid #eef0f3; }
.innings-scorecard h4 { margin: 16px 0 8px; }
.innings-scorecard .innings-summary {
  display: flex !important; justify-content: space-between; align-items: center; gap: 12px;
  position: static !important; margin: 10px 0 0 !important; padding: 10px 12px !important;
  background: #f7f8fa !important; color: #1f2937 !important;
}
.admin-box + .admin-box, .innings-scorecard + .innings-scorecard { margin-top: 12px; }
.content-section:has(.match-details-page) {
  border: 0 !important; box-shadow: none !important; padding: 0 !important;
}
.match-details-page {
  border: 1px solid rgba(100, 116, 139, .4) !important; border-radius: 16px !important;
  padding: 12px !important; box-sizing: border-box; margin-bottom: 20px;
  box-shadow: 0 4px 16px rgba(15, 23, 42, .08) !important;
}
.content-section .match-details-page { background: transparent !important; }
.match-details-page .innings-scorecard {
  border: 1px solid rgba(100, 116, 139, .4) !important; border-radius: 12px !important;
  padding: 12px !important; box-shadow: none !important;
}
.match-details-page .innings-scorecard .innings-heading {
  border: 1px solid #e5e7eb !important; border-radius: 9px !important; padding: 10px 12px !important;
}
.match-details-page .innings-scorecard .table-wrapper {
  border: 1px solid #e5e7eb !important; border-radius: 9px !important;
}
.team-card > img {
  width: 100% !important; height: 160px !important; object-fit: contain !important;
  object-position: center; background: #fff; padding: 8px; box-sizing: border-box;
}
.team-player-list .team-player-row {
  display: grid !important; grid-template-columns: minmax(0, 1fr) 48px 88px;
  gap: 8px; align-items: center; text-align: left;
}
.team-player-list .team-player-row span { margin: 0 !important; float: none !important; overflow-wrap: anywhere; }
.team-player-list .team-player-row span:nth-child(2) { text-align: center; }
.team-player-list .team-player-row span:nth-child(3) { text-align: right; }
`

function App() {
  const [cache] = useState(readDataCache)
  const matchExtras = useMatchExtras()
  const [synced, setSynced] = useState(false)
  const [coreReady, setCoreReady] = useState(false)
  const [activePage, setActivePage] = useState(() => {
    const savedPage = localStorage.getItem(ACTIVE_PAGE_KEY)
    return [...navigation, 'Admin'].includes(savedPage) ? savedPage : 'Live Score'
  })
  const [seasonNumber, setSeasonNumber] = useState(cache.seasonNumber ?? null)
  const [selectedMatch, setSelectedMatch] = useState(null)
  const [loading, setLoading] = useState(!cache.activeSeason)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState('')
  const [activeSeason, setActiveSeason] = useState(cache.activeSeason ?? null)
  const [seasons, setSeasons] = useState(cache.seasons ?? [])
  const [teams, setTeams] = useState(cache.teams ?? [])
  const [matches, setMatches] = useState(cache.matches ?? [])
  const [innings, setInnings] = useState(cache.innings ?? [])
  const [results, setResults] = useState(cache.results ?? [])
  const [pointsTable, setPointsTable] = useState(cache.pointsTable ?? [])
  const [deliveries, setDeliveries] = useState(cache.deliveries ?? [])
  const [players, setPlayers] = useState(cache.players ?? [])
  const [adminToken, setAdminToken] = useState('')
  const [adminChecking, setAdminChecking] = useState(true)

  useEffect(() => {
    let cancelled = false

    async function checkAdminSession() {
      const token = localStorage.getItem(ADMIN_SESSION_KEY)
      const lastActivity = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      if (token && lastActivity && Date.now() - lastActivity >= ADMIN_IDLE_TIMEOUT_MS) {
        localStorage.removeItem(ADMIN_SESSION_KEY)
        localStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY)
      }
      if (!token || (lastActivity && Date.now() - lastActivity >= ADMIN_IDLE_TIMEOUT_MS)) {
        if (!cancelled) setAdminChecking(false)
        return
      }

      try {
        const data = await callRpc('cricket_admin_is_valid', { p_token: token })
                if (cancelled) return
        if (data === true) {
          localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
          setAdminToken(token)
        } else {
          localStorage.removeItem(ADMIN_SESSION_KEY)
          localStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY)
        }
      } catch {
        // network error par session mat hatao, agle refresh par dobara check hoga
      } finally {
        if (!cancelled) setAdminChecking(false)
      }
    }

    checkAdminSession()
    return () => { cancelled = true }
  }, [])

  const handleAdminLogin = (token) => {
    localStorage.setItem(ADMIN_SESSION_KEY, token)
    localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))
    setAdminToken(token)
  }

  async function handleAdminLogout() {
    const token = adminToken
    localStorage.removeItem(ADMIN_SESSION_KEY)
    localStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY)
    setAdminToken('')
    if (token) await supabase.rpc('cricket_admin_logout', { p_token: token })
  }

  useEffect(() => {
    localStorage.setItem(ACTIVE_PAGE_KEY, activePage)
  }, [activePage])

  useEffect(() => {
    if (!adminToken) return undefined

    let lastPing = 0
    const recordActivity = () => {
      const last = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      // 12 ghante baad wapas aane par pehla click timer reset na kare
      if (last && Date.now() - last >= ADMIN_IDLE_TIMEOUT_MS) return handleAdminLogout()
      localStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()))

      // server ka 12 ghante wala time bhi aage badhao (1 minute me max ek call)
      if (Date.now() - lastPing < 60000) return
      lastPing = Date.now()
      supabase.rpc('cricket_admin_is_valid', { p_token: adminToken }).then(({ data, error }) => {
        if (!error && data === false) handleAdminLogout()
      })
    }

    const lastActivity = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
    if (!lastActivity) recordActivity()
    else if (Date.now() - lastActivity >= ADMIN_IDLE_TIMEOUT_MS) {
      handleAdminLogout()
      return undefined
    }

    const activityEvents = ['pointerdown', 'keydown', 'input', 'change', 'touchstart', 'scroll']
    activityEvents.forEach((eventName) => window.addEventListener(eventName, recordActivity, true))

    const idleCheck = window.setInterval(() => {
      const latestActivity = Number(localStorage.getItem(ADMIN_LAST_ACTIVITY_KEY) || 0)
      if (latestActivity && Date.now() - latestActivity >= ADMIN_IDLE_TIMEOUT_MS) {
        handleAdminLogout()
      }
    }, 15000)

    return () => {
      activityEvents.forEach((eventName) => window.removeEventListener(eventName, recordActivity, true))
      window.clearInterval(idleCheck)
    }
  }, [adminToken])

  const fetchSeq = useRef(0)
  const appliedSeq = useRef(0)
  const liveApplied = useRef({ seq: 0, matchIds: [] })
  const writeVersion = useRef(0)
  const pendingWrites = useRef(0)
  const matchesRef = useRef([])
  useEffect(() => { matchesRef.current = matches }, [matches])

  const beginWrite = useCallback((inningsId, change) => {
    pendingWrites.current += 1
    writeVersion.current += 1
    setInnings((current) => current.map((item) => item.id !== inningsId ? item : {
      ...item,
      total_runs: Number(item.total_runs || 0) + change.runs,
      legal_balls: Number(item.legal_balls || 0) + change.balls,
      wickets: Number(item.wickets || 0) + change.wickets,
    }))
    if (change.ball) setDeliveries((current) => [...current, change.ball])
  }, [])

  const endWrite = useCallback(() => {
    pendingWrites.current -= 1
    writeVersion.current += 1
  }, [])

  // halka refresh: match status, result, score aur live balls
  const liveStarted = useRef(0)
  const statusChanged = useRef(false)
  const refreshLive = useCallback(async (matchId) => {
    const known = matchesRef.current
    if (!known.length || pendingWrites.current) return
    // pichla refresh chal raha ho to naya mat shuru karo (slow network)
    if (!matchId && Date.now() - liveStarted.current < 8000) return

    const allIds = known.map((match) => match.id)
    const seq = ++fetchSeq.current
    const version = writeVersion.current
    liveStarted.current = Date.now()
    try {
      // Admin action ke baad sirf usi match ka data fetch karo.
      // Background polling ke waqt existing all-match refresh behavior same rahega.
      const matchQuery = supabase.from('cricket_matches')
        .select('id, season_id, match_number, stage, match_title, team1_id, team2_id, scheduled_at, venue, total_overs, total_wickets, status, toss_winner_team_id, toss_decision')
      const resultQuery = supabase.from('cricket_match_results')
        .select('id, match_id, winner_team_id, result_type, result_description, completed_at')
      const inningsQuery = supabase.from('cricket_innings').select('*')

      const [matchRes, resultRes, inningsRes] = await Promise.all([
        (matchId ? matchQuery.eq('id', matchId) : matchQuery.in('id', allIds))
          .order('match_number', { ascending: true, nullsFirst: false }),
        matchId ? resultQuery.eq('match_id', matchId) : resultQuery.in('match_id', allIds),
        (matchId ? inningsQuery.eq('match_id', matchId) : inningsQuery.in('match_id', allIds))
          .order('innings_number'),
      ])
      if (matchRes.error || resultRes.error || inningsRes.error) return

      // live matches, abhi khatam / restart hue matches, aur jis match me admin ne ball dala
      const isLiveStatus = (status) => ['Live', 'Innings Break'].includes(status)
      const changed = matchRes.data.filter((match) =>
        known.find((item) => item.id === match.id)?.status !== match.status)
      const targetIds = matchRes.data
        .filter((match) => match.id === matchId || isLiveStatus(match.status) || changed.includes(match))
        .map((match) => match.id)
      const inningsData = inningsRes.data.filter((item) => targetIds.includes(item.match_id))

      const ids = inningsData.map((item) => item.id)
      const { data: deliveryData, error: deliveryError } = ids.length
        ? await fetchDeliveries(ids)
        : { data: [], error: null }
      if (deliveryError) return

      // beech me naya ball dala gaya ya naya data aa chuka, to purana data chhod do
      if (version !== writeVersion.current || seq < appliedSeq.current) return
      appliedSeq.current = seq
      liveApplied.current = { seq, matchIds: targetIds }

      if (matchId) {
        setMatches((current) => [
          ...current.filter((item) => item.id !== matchId),
          ...matchRes.data,
        ])
        setResults((current) => [
          ...current.filter((item) => item.match_id !== matchId),
          ...resultRes.data,
        ])
      } else {
        setMatches(matchRes.data)
        setResults(resultRes.data)
      }
      setInnings((current) => [
        ...current.filter((item) => !targetIds.includes(item.match_id)),
        ...inningsData,
      ].sort((a, b) => a.innings_number - b.innings_number))
      setDeliveries((current) => [
        ...current.filter((ball) => !ids.includes(ball.innings_id)),
        ...deliveryData,
      ])
      // match start / khatam hua: points table waghera ke liye poora refresh
      if (changed.length) statusChanged.current = true
    } catch {
      // network error: agla refresh dobara try karega
    } finally {
      liveStarted.current = 0
    }
  }, [])

  const loadData = useCallback(async () => {
    setError('')

    const { data: seasonData, error: seasonError } = await supabase
      .from('cricket_seasons')
            .select('id, season_name, status, created_at, completed_at, playoff_format')
      .order('created_at', { ascending: false })

    if (seasonError) {
      setError(seasonError.message)
      setLoading(false)
      return
    }

    const seasonList = seasonData || []
    setSeasons(seasonList)

    const selectedSeason = seasonList.find((season) => season.status === 'ongoing') || seasonList[0] || null
    setActiveSeason(selectedSeason)

    const seasonIndex = seasonList.findIndex((season) => season.id === selectedSeason?.id)
    const savedNumber = getSeasonNumber(selectedSeason?.season_name)
    setSeasonNumber(savedNumber || (selectedSeason ? seasonList.length - seasonIndex : null))

    if (!selectedSeason) {
      setTeams([])
      setMatches([])
      setInnings([])
      setResults([])
      setPointsTable([])
      setDeliveries([])
      setPlayers([])
      setCoreReady(true)
      setSynced(true)
      setLoading(false)
      return
    }

    const [
      { data: teamData, error: teamError },
      { data: matchData, error: matchError },
      { data: pointsData, error: pointsError },
      { data: playerData, error: playerError },
    ] = await Promise.all([
      supabase.from('cricket_season_teams')
        .select('id, season_id, team_name, logo_url, logo_path')
        .eq('season_id', selectedSeason.id).order('team_name'),

      supabase.from('cricket_matches')
        .select('id, season_id, match_number, stage, match_title, team1_id, team2_id, scheduled_at, venue, total_overs, total_wickets, status, toss_winner_team_id, toss_decision')
        .eq('season_id', selectedSeason.id)
        .order('match_number', { ascending: true, nullsFirst: false }),

      supabase.from('cricket_points_table')
        .select('id, season_id, team_id, matches_played, wins, losses, ties, no_results, points, net_run_rate')
        .eq('season_id', selectedSeason.id)
        .order('points', { ascending: false })
        .order('net_run_rate', { ascending: false }),

      supabase.from('cricket_season_players')
        .select('id, season_id, team_id, player_name, player_role, jersey_number, photo_url')
        .eq('season_id', selectedSeason.id),
    ])

    if (teamError || matchError || pointsError || playerError) {
      setError(teamError?.message || matchError?.message || pointsError?.message || playerError?.message)
      setLoading(false)
      return
    }

    const matchList = matchData || []
    const matchIds = matchList.map((match) => match.id)

    setTeams(teamData || [])
    setMatches(matchList)
    setPointsTable(pointsData || [])
    setPlayers(playerData || [])

    if (!matchIds.length) {
      setInnings([])
      setResults([])
      setDeliveries([])
      setCoreReady(true)
      setSynced(true)
      setLoading(false)
      return
    }

    const seq = ++fetchSeq.current
    const version = writeVersion.current
    const canApply = () => version === writeVersion.current && !pendingWrites.current

    const [
      { data: inningsData, error: inningsError },
      { data: resultData, error: resultError },
    ] = await Promise.all([
      supabase.from('cricket_innings')
        .select('*')
        .in('match_id', matchIds).order('innings_number'),

      supabase.from('cricket_match_results')
        .select('id, match_id, winner_team_id, result_type, result_description, completed_at')
        .in('match_id', matchIds),
    ])

    if (inningsError || resultError) {
      setError(inningsError?.message || resultError?.message)
      setLoading(false)
      return
    }

    const inningsList = inningsData || []
    if (liveApplied.current.seq <= seq) setResults(resultData || [])

    // Navigation and the dashboard can render before all ball-by-ball pages arrive.
    if (canApply() && liveApplied.current.seq <= seq) setInnings(inningsList)
    setCoreReady(true)
    setLoading(false)

    const inningsIds = inningsList.map((item) => item.id)
    const { data: deliveryData, error: deliveryError } = inningsIds.length
      ? await fetchDeliveries(inningsIds)
      : { data: [], error: null }

    if (deliveryError) {
      setError(deliveryError.message)
      setLoading(false)
      return
    }

    if (canApply()) {
      // agar beech me live refresh naya data la chuka hai to us match ka data wahi rakho
      const newer = liveApplied.current.seq > seq ? liveApplied.current.matchIds : []
      appliedSeq.current = Math.max(appliedSeq.current, seq)

      setInnings((current) => [
        ...inningsList.filter((item) => !newer.includes(item.match_id)),
        ...current.filter((item) => newer.includes(item.match_id)),
      ].sort((a, b) => a.innings_number - b.innings_number))
      setDeliveries((current) => {
        const keep = current.filter((ball) => !inningsIds.includes(ball.innings_id)
          ? false
          : newer.includes(inningsList.find((item) => item.id === ball.innings_id)?.match_id))
        const keptIds = new Set(keep.map((ball) => ball.innings_id))
        return [...(deliveryData || []).filter((ball) => !keptIds.has(ball.innings_id)), ...keep]
      })
    }

    setSynced(true)
    setLoading(false)
  }, [])

  useEffect(() => {
    if (loading) return undefined
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(DATA_CACHE_KEY, JSON.stringify({
          seasonNumber, activeSeason, seasons, teams, matches, innings, results, pointsTable, deliveries, players,
        }))
      } catch {
        // storage full: cache ke bina bhi app chalegi
      }
    }, 500)
    return () => window.clearTimeout(timer)
  }, [loading, seasonNumber, activeSeason, seasons, teams, matches, innings, results, pointsTable, deliveries, players])

  // ek time par ek hi load chale, taaki purana data naye data ke upar na aaye
  const runningLoad = useRef(Promise.resolve())
  const queuedLoad = useRef(null)
  const refreshData = useCallback(() => {
    if (!queuedLoad.current) {
      queuedLoad.current = runningLoad.current.then(() => {
        queuedLoad.current = null
        runningLoad.current = loadData().catch((err) => {
          setError(err?.message || 'Unable to load cricket data. Please try again.')
          setLoading(false)
        })
        return runningLoad.current
      })
    }
    return queuedLoad.current
  }, [loadData])

  useEffect(() => { refreshData() }, [refreshData])

  // har 2 second me halka refresh, har 30 second me poora refresh
  useEffect(() => {
    let tick = 0
    const timer = window.setInterval(() => {
      if (document.hidden) return
      tick += 1
      if (tick % 15 === 0 || statusChanged.current) {
        statusChanged.current = false
        refreshData()
      }
      refreshLive()
    }, 2000)

    // phone screen on karne / app par wapas aane par turant refresh
    const wakeUp = () => {
      if (document.hidden) return
      liveStarted.current = 0
      refreshLive()
    }
    const wakeEvents = ['focus', 'online', 'pageshow']
    wakeEvents.forEach((name) => window.addEventListener(name, wakeUp))
    document.addEventListener('visibilitychange', wakeUp)

    return () => {
      window.clearInterval(timer)
      wakeEvents.forEach((name) => window.removeEventListener(name, wakeUp))
      document.removeEventListener('visibilitychange', wakeUp)
    }
  }, [refreshData, refreshLive])

  useEffect(() => {
    let liveTimer
    // ek ball par kai event aate hain, unhe ek refresh me jodo
    const onLiveChange = () => {
      window.clearTimeout(liveTimer)
      liveTimer = window.setTimeout(() => refreshLive(), 150)
    }
    const channel = REALTIME_TABLES.reduce(
      (current, table) => current.on('postgres_changes', { event: '*', schema: 'public', table },
        ['cricket_innings', 'cricket_deliveries'].includes(table) ? onLiveChange : refreshData),
      supabase.channel('cricket-public-updates')
    ).subscribe()

    return () => {
      window.clearTimeout(liveTimer)
      supabase.removeChannel(channel)
    }
  }, [refreshData, refreshLive])

  const sortMatches = (list) => [...list].sort(byMatchNumber)
  const matchesWithStatus = (...statuses) => sortMatches(matches.filter((match) => statuses.includes(match.status)))

  const liveMatches = sortMatches(matches.filter((match) => ['Live', 'Innings Break'].includes(match.status) ||
    (match.status === 'Completed' && matchExtras.extras[match.id]?.super_over?.status === 'live')))
  // Super Over jeetne wali team ko result me winner dikhao
  const superWins = Object.values(matchExtras.extras).filter((row) => row.super_over?.winnerId)
  const shownResults = [
    ...results.filter((item) => !superWins.some((row) => row.match_id === item.match_id)),
    ...superWins.map((row) => ({
      ...results.find((item) => item.match_id === row.match_id),
      match_id: row.match_id,
      winner_team_id: row.super_over.winnerId,
      result_description: `${getTeamName(teams, row.super_over.winnerId)} won the Super Over`,
      superOver: true,
    })),
  ]
  const upcomingMatches = matchesWithStatus('Upcoming')
  const completedMatches = matchesWithStatus('Completed', 'Cancelled')
  const completedTime = (match) => Date.parse(results.find((item) => item.match_id === match.id)?.completed_at ||
    matchExtras.extras[match.id]?.updated_at || 0) || 0
  const lastCompleted = [...completedMatches].sort((a, b) => completedTime(b) - completedTime(a)).slice(0, 1)
  const tossDoneMatches = upcomingMatches.filter((match) => match.toss_winner_team_id)
  const grandFinal = matches.find((match) =>
    /final/i.test(getStageLabel(match)) && !/semi|quarter/i.test(getStageLabel(match)))
  const noUpcomingText = !matches.length || (grandFinal && grandFinal.status !== 'Completed')
    ? 'No upcoming matches scheduled.'
    : grandFinal ? 'Tournament completed.' : 'Playoffs coming soon.'

  async function openMatch(match) {
    setSelectedMatch(match)
    setDetailLoading(true)

    const inningsIds = getMatchInnings(innings, match.id).map((item) => item.id)

    if (!synced && inningsIds.length) {
      const { data, error: deliveryError } = await fetchDeliveries(inningsIds)

      if (deliveryError) setError(deliveryError.message)
      else {
        setDeliveries((current) => [
          ...current.filter((ball) => !inningsIds.includes(ball.innings_id)),
          ...(data || []),
        ])
      }
    }

    setDetailLoading(false)
  }

  function renderMatchList(matchList, emptyMessage, showToss = false) {
    if (!matchList.length) return <div className="empty-state">{emptyMessage}</div>

    return (
      <div className="match-grid">
        {matchList.map((match) => (
          <MatchCard
            key={match.id}
            match={match}
            teams={teams}
            innings={innings}
            results={shownResults}
            deliveries={deliveries}
            players={players}
            showToss={showToss}
            onClick={() => openMatch(match)}
          />
        ))}
      </div>
    )
  }

  function renderLiveMatches(matchList) {
    if (!matchList.length) return <div className="empty-state">No live matches right now.</div>

    return matchList.map((match) => (
      <div key={match.id} className="match-details-page">
        <LiveScoreBox match={match} teams={teams} innings={innings} results={shownResults}
          deliveries={deliveries} players={players} />

        <SuperOverScorecards match={match} teams={teams} players={players} />

        <InningsTabs inningsList={getMatchInnings(innings, match.id)} deliveries={deliveries}
          players={players} teams={teams} startLatest />
      </div>
    ))
  }

  function renderContent() {
    if (activePage === 'Admin') {
      if (adminChecking) return <div className="empty-state">Checking Admin session...</div>
      if (!adminToken) return <AdminLogin onLogin={handleAdminLogin} />
      if (!coreReady) return (
        <div className="empty-state">
          {error ? <><p>Unable to load latest data. {error}</p>
            <button className="retry-button" onClick={refreshData}>Try Again</button></>
            : 'Loading latest data...'}
        </div>
      )

      return (
        <>
        {!synced && error && <div className="error-state">
          <p>Unable to load match deliveries. {error}</p>
          <button className="retry-button" onClick={refreshData}>Try Again</button>
        </div>}
        <AdminDashboard
          dataReady={synced}
          results={shownResults}
          token={adminToken}
          activeSeason={activeSeason}
          seasons={seasons}
          teams={teams}
          players={players}
          matches={matches}
          innings={innings}
          deliveries={deliveries}
          onRefresh={refreshData}
          onRefreshLive={refreshLive}
          onBeginWrite={beginWrite}
          onEndWrite={endWrite}
          onLogout={handleAdminLogout}
        />
        </>
      )
    }

    if (loading) return <div className="empty-state">Loading Cricket data...</div>

    if (error && !activeSeason) {
      return (
        <div className="error-state">
          <h3>Unable to load Cricket data</h3>
          <p>{error}</p>
          <button className="retry-button" onClick={refreshData}>Try Again</button>
        </div>
      )
    }

    if (!activeSeason) {
      return (
        <div className="empty-season">
          <div className="empty-icon">🏏</div>
          <h2>Welcome to Tawarewadi Premier League</h2>
          <p>No Cricket season has been created yet.</p>
          <p>Once management imports an Auction season, its teams and sold players will appear here.</p>
        </div>
      )
    }

    if (selectedMatch) {
      if (detailLoading) return <div className="empty-state">Loading match scorecard...</div>
      return (
        <MatchDetails
          match={matches.find((item) => item.id === selectedMatch.id) || selectedMatch}
          teams={teams}
          innings={innings}
          results={shownResults}
          deliveries={deliveries}
          players={players}
          onBack={() => setSelectedMatch(null)}
        />
      )
    }

    if (activePage === 'Live Score') {
      return (
        <>
          <section className="content-section">
            <div className="section-heading" style={{ justifyContent: 'flex-start' }}>
              <span className="live-indicator" style={{ padding: '6px 14px', borderRadius: 20, background: '#dcfce7', color: '#166534', fontSize: 12 }}>● LIVE</span>
            </div>
            {/* ek hi box: live match, warna toss ho chuka agla match, warna pichla result */}
            {renderLiveMatches(liveMatches.length ? liveMatches
              : tossDoneMatches.length ? tossDoneMatches.slice(0, 1) : lastCompleted)}
          </section>

          <section className="content-section">
            <div className="section-heading"><h2>Upcoming Match</h2></div>
            {renderMatchList(upcomingMatches.filter((match) => !match.toss_winner_team_id).slice(0, 1), noUpcomingText)}
          </section>
        </>
      )
    }

    if (activePage === 'Teams') {
      return (
        <section className="content-section">
          <div className="section-heading"><h2>Teams</h2></div>
          {teams.length === 0 ? (
            <div className="empty-state">No teams imported for this season.</div>
          ) : (
            <div className="team-grid">
              {teams.map((team) => {
                const teamPlayers = players.filter((player) => player.team_id === team.id)

                return (
                  <article className="team-card" key={team.id}>
                    {team.logo_url
                      ? <img src={team.logo_url} alt={team.team_name} />
                      : <div className="team-placeholder">🏏</div>}
                    <h3>{team.team_name}</h3>
                    <p>{teamPlayers.length} players</p>
                    <div className="team-player-list">
                      {teamPlayers.map((player) => (
                        <div key={player.id} className="team-player-row">
                          <span>{player.player_name}</span>
                          <span>{player.jersey_number ? `#${player.jersey_number}` : ''}</span>
                          <span>{player.player_role}</span>
                        </div>
                      ))}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )
    }

    if (activePage === 'Matches' || activePage === 'Schedule') {
      return (
        <section className="content-section">
          <div className="section-heading"><h2>Scorecards</h2></div>
          {renderMatchList(sortMatches(matches), 'No matches scheduled yet.')}
        </section>
      )
    }

    if (activePage === 'Points Table') {
      const leagueTable = getLeagueTable(pointsTable, matches, innings, shownResults, players)
      return (
        <section className="content-section">
          {pointsTable.length === 0
            ? <div className="empty-state">Points table is not available yet.</div>
            : <PointsBoard rows={leagueTable} teams={teams} matches={matches} />}
          <PlayoffFlow season={activeSeason} matches={matches} results={shownResults}
            pointsTable={leagueTable} teams={teams} />
        </section>
      )
    }

    if (activePage === 'Player Stats') {
      return <PlayerStats seasonId={activeSeason.id} matches={matches} innings={innings} deliveries={deliveries} players={players} teams={teams} />
    }

    if (activePage === 'Results') {
      return (
        <section className="content-section">
          <div className="section-heading"><h2>Match Results</h2></div>
          {renderMatchList([...completedMatches].reverse(), 'No completed matches yet.')}
        </section>
      )
    }

    return null
  }

  const openPage = (page) => { setSelectedMatch(null); setActivePage(page) }

  return (
    <ExtrasContext.Provider value={matchExtras}>
    <div className="app">
      <style>{borderStyles}</style>
      <header className="site-header">
        <div className="header-inner">
          <div className="brand">
            <div className="brand-logo">
              <img src="/tpl-logo.png.jpg" alt="TPL logo"
                style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
            </div>
            <h3>
              Tawarewadi Premier League {new Date(
                matches.find((match) => match.scheduled_at)?.scheduled_at ||
                activeSeason?.created_at || Date.now()
              ).getFullYear()}
              {seasonNumber ? ` - Season ${seasonNumber}` : ''}
            </h3>
          </div>

          <div className="header-navigation">
            <nav className="navigation">
              {navigation.map((item) => (
                <button key={item}
                  className={`nav-button ${activePage === item ? 'active' : ''}`}
                  onClick={() => openPage(item)}>
                  {item}
                </button>
              ))}
            </nav>

            <button className={`nav-button admin-nav-button ${activePage === 'Admin' ? 'active' : ''}`}
              onClick={() => openPage('Admin')}>
              Admin
            </button>
          </div>
        </div>
      </header>

      <main className="main-content">
        {activeSeason && !['Admin', 'Live Score'].includes(activePage) && (
          <div className="season-label">
            <span className="season-dot" />
            {activeSeason.season_name}
          </div>
        )}
        {renderContent()}
      </main>

      <footer className="site-footer">
        <p>© {new Date().getFullYear()} Tawarewadi Premier League | Cricket Tournament</p>
      </footer>
    </div>
    </ExtrasContext.Provider>
  )
}

export default App
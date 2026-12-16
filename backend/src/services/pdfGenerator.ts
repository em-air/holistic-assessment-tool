import logger from '../lib/logger.js';
import PDFDocument from 'pdfkit';
import type { Profile, QuizResult } from '../types/database.js';

export interface ReportData {
  profile: Profile;
  mindResults: QuizResult[];
  oralResults: QuizResult[];
  academicResults: QuizResult[];
  learningResults: QuizResult[];
  generatedAt: Date;
  audience?: 'parent' | 'teacher';
}

const C = {
  navy: '#1e3a5f',
  ink: '#111827',
  sub: '#374151',
  muted: '#6b7280',
  light: '#9ca3af',
  line: '#d1d5db',
  headBg: '#eef2f7',
};

// ─── Helpers ──────────────────────────────────────────────────────────

function parseAdditionalData(data: unknown): Record<string, any> | null {
  if (!data) return null;
  if (typeof data === 'string') { try { return JSON.parse(data); } catch { return null; } }
  return data as Record<string, any>;
}

const avg = (rs: QuizResult[]) => rs.length ? Math.round(rs.reduce((s, r) => s + r.percentage, 0) / rs.length) : 0;
const byPct = (rs: QuizResult[]) => [...rs].sort((a, b) => b.percentage - a.percentage);
const lc = (s: string) => s.replace(/\s+(quiz|test|assessment)$/i, ' activities').trim().toLowerCase();

/** Names of the best and weakest result in a set (weakest only if it differs and is below 70%). */
function extremes(rs: QuizResult[]) {
  const sorted = byPct(rs);
  const top = sorted[0];
  const low = sorted[sorted.length - 1];
  return {
    top: top ? lc(top.quiz_name) : null,
    low: low && low !== top && low.percentage < 70 ? lc(low.quiz_name) : null,
  };
}

const PENDING = 'Not assessed yet.';

const STYLE_TEXT: Record<string, { label: string; obs: string; rec: string }> = {
  visual: { label: 'visual', obs: 'learns best through pictures, diagrams and things they can see', rec: 'Use pictures, diagrams, colour-coding and visual schedules when introducing new ideas.' },
  auditory: { label: 'auditory', obs: 'learns best by listening, talking and discussing', rec: 'Explain ideas aloud, use songs, rhymes and discussion, and let {name} talk through their thinking.' },
  'reading-writing': { label: 'reading/writing', obs: 'learns best through words, labels and written notes', rec: 'Provide written instructions and let {name} show understanding through drawing, labelling and early writing.' },
  kinesthetic: { label: 'hands-on', obs: 'learns best by doing, touching and moving', rec: 'Use hands-on activities, blocks, sorting objects and movement to introduce concepts.' },
};

function learningStyle(rs: QuizResult[]): string | null {
  const r = rs.find(x => x.quiz_id === 'learning-styles');
  const ad = r ? parseAdditionalData(r.additional_data) : null;
  const st = ad?.dominantStyle ?? (ad?.primaryDimension === 'reading' ? 'reading-writing' : ad?.primaryDimension);
  return st && STYLE_TEXT[st] ? st : null;
}

// ─── Observation builders (one per developmental area) ────────────────

interface Ctx {
  mind: QuizResult[];
  oral: QuizResult[];
  academic: QuizResult[];
  learning: QuizResult[];
  all: QuizResult[];
}

function cognitiveObs(c: Ctx): string {
  const rs = c.mind.filter(r => !['attention-assessment', 'social-emotional', 'learning-styles', 'picture-sequence'].includes(r.quiz_id));
  if (!rs.length) return PENDING;
  const a = avg(rs);
  const { top, low } = extremes(rs);
  if (a >= 75) return `Shows strong reasoning skills${top ? `, especially in ${top}` : ''}. Sorts, compares and spots patterns with confidence.${low ? ` ${cap(low)} is the one area to keep practising.` : ''}`;
  if (a >= 60) return `Is developing reasoning skills and manages familiar tasks well${top ? `, with ${top} a relative strength` : ''}.${low ? ` Needs more practice with ${low}.` : ' Longer or less familiar tasks may need support.'}`;
  return `Finds sorting, comparing and pattern tasks challenging and benefits from adult guidance${low ? `, especially with ${low}` : ''}. Concrete, hands-on examples help.`;
}

function attentionObs(c: Ctx): string {
  const r = c.mind.find(x => x.quiz_id === 'attention-assessment');
  if (!r) return PENDING;
  const ad = parseAdditionalData(r.additional_data) || {};
  const focus = String(ad.focusingLevel ?? '');
  const shift = String(ad.shiftingLevel ?? '');
  const strong = (s: string) => /strong|good|high/i.test(s);
  const weak = (s: string) => /developing|low|weak|needs/i.test(s);
  if (strong(focus) && weak(shift)) return 'Stays focused well once settled, but finds it harder to move from one activity to the next.';
  if (weak(focus) && strong(shift)) return 'Moves between activities easily but has difficulty keeping attention on one task for long.';
  if (weak(focus) && weak(shift)) return 'Attention drifts quickly and changes of activity are difficult; short, clearly structured tasks work best.';
  if (strong(focus) && strong(shift)) return 'Stays engaged for longer periods and moves between activities smoothly.';
  if (r.percentage >= 75) return 'Stays engaged well during structured activities.';
  if (r.percentage >= 60) return 'Attention is steady during short activities but may fade during longer ones.';
  return 'Attention is still developing; stays engaged best in short, hands-on activities.';
}

function languageObs(c: Ctx): string {
  const rs = c.oral;
  if (!rs.length) return PENDING;
  const a = avg(rs);
  const { top, low } = extremes(rs);
  if (a >= 75) return `Understands instructions and expresses ideas well${top ? `; ${top} is a clear strength` : ''}.`;
  if (a >= 60) return `Understands simple instructions but needs some support expressing ideas${low ? `, particularly in ${low}` : ''}.`;
  return `Needs support to understand longer instructions and to put ideas into words${low ? `, especially in ${low}` : ''}.`;
}

function sel(c: Ctx) {
  const r = c.mind.find(x => x.quiz_id === 'social-emotional') ?? c.learning.find(x => x.quiz_id === 'social-emotional');
  const ad = r ? parseAdditionalData(r.additional_data) : null;
  return { r, ad, strength: ad?.primaryStrength as string | undefined, scores: ad?.dimensionScores as Record<string, number> | undefined };
}

function socialObs(c: Ctx): string {
  const { r, strength, scores } = sel(c);
  if (!r) return PENDING;
  const ps = scores?.PS;
  if (strength === 'PS' || (ps != null && ps >= 70)) return 'Cooperates well, enjoys helping others and is a kind, supportive presence in group play.';
  if (ps != null && ps < 50) return 'Is still building confidence playing with others and does best with one or two familiar children.';
  return 'Plays well with others in small groups and is developing cooperation and sharing skills.';
}

function emotionalObs(c: Ctx): string {
  const { r, strength, scores } = sel(c);
  if (!r) return PENDING;
  const sr = scores?.SR;
  const ea = scores?.EA;
  if (strength === 'SR' || (sr != null && sr >= 70)) return 'Stays calm under pressure and keeps trying when an activity is difficult.';
  if (strength === 'EA' || (ea != null && ea >= 70)) return 'Notices and understands feelings in themselves and others; may still need help managing big emotions.';
  if (sr != null && sr < 50) return 'Becomes frustrated when an activity is difficult and benefits from teacher support to try again.';
  return 'Is learning to name feelings and cope with challenge; encouragement helps them keep going.';
}

function approachesObs(c: Ctx): string {
  const st = learningStyle(c.learning.concat(c.mind));
  const mem = c.mind.find(r => r.quiz_id === 'picture-sequence');
  const parts: string[] = [];
  if (st) parts.push(`Participates best in ${STYLE_TEXT[st].label} activities and ${STYLE_TEXT[st].obs}.`);
  if (mem) parts.push(mem.percentage >= 75 ? 'Remembers sequences and details well.' : mem.percentage >= 60 ? 'Remembers familiar sequences but may need reminders for longer ones.' : 'Needs reminders and visual cues to recall steps and sequences.');
  return parts.length ? parts.join(' ') : PENDING;
}

function academicObs(c: Ctx): string {
  const rs = c.academic;
  if (!rs.length) return PENDING;
  const a = avg(rs);
  const { top, low } = extremes(rs);
  if (a >= 75) return `Shows secure early literacy skills${top ? `, particularly in ${top}` : ''}.${low ? ` Still building ${low}.` : ''}`;
  if (a >= 60) return `Recognises many letters and words and is building early literacy skills${low ? `; ${low} needs more practice` : ''}.`;
  return `Is at the early stage of letters, sounds and words${low ? `, with ${low} needing the most support` : ''}.`;
}

function cap(s: string) { return s.charAt(0).toUpperCase() + s.slice(1); }

// ─── Recommendations ──────────────────────────────────────────────────

function buildRecommendations(c: Ctx, name: string, audience: 'parent' | 'teacher'): string[] {
  const recs: string[] = [];
  const st = learningStyle(c.learning.concat(c.mind));
  recs.push(st ? STYLE_TEXT[st].rec.replace('{name}', name) : 'Mix pictures, talk and hands-on activities, and notice which one engages them most.');

  const att = c.mind.find(r => r.quiz_id === 'attention-assessment');
  if (att) {
    const ad = parseAdditionalData(att.additional_data) || {};
    const weakFocus = /developing|low|weak|needs/i.test(String(ad.focusingLevel ?? '')) || (!ad.focusingLevel && att.percentage < 60);
    const weakShift = /developing|low|weak|needs/i.test(String(ad.shiftingLevel ?? ''));
    if (weakFocus) recs.push('Provide short activities and movement opportunities when needed.');
    if (weakShift) recs.push('Give a short warning before changing activities and use a simple visual routine.');
  }

  if (c.oral.length && avg(c.oral) < 75) recs.push('Use pictures and simple questions to support language development, and allow time to answer.');
  if (c.academic.length && avg(c.academic) < 75) {
    const { low } = extremes(c.academic);
    recs.push(`Use hands-on activities to build ${low ?? 'letter, sound and number'} skills in small, playful steps.`);
  }

  const { r, scores, strength } = sel(c);
  if (r) {
    if ((scores?.PS != null && scores.PS < 60) || strength === 'EA') recs.push('Begin with small-group activities to support social participation.');
    if (scores?.SR != null && scores.SR < 60) recs.push('Stay close during difficult tasks and help them take a breath and try again.');
  }

  const cog = c.mind.filter(x => !['attention-assessment', 'social-emotional', 'learning-styles', 'picture-sequence'].includes(x.quiz_id));
  if (cog.length && avg(cog) < 75) {
    const { low } = extremes(cog);
    recs.push(`Practise ${low ?? 'sorting, patterns and comparing'} with real objects before moving to pictures or words.`);
  }

  recs.push(`Give positive feedback and appropriate challenges to build ${name}'s confidence.`);
  recs.push(audience === 'teacher'
    ? `Continue observing ${name}'s progress and update the profile.`
    : `Keep sharing what you notice at home with ${name}'s teacher so the profile stays up to date.`);
  return recs;
}

// ═══════════════════════════════════════════════════════════════════
//  PDF GENERATION
// ═══════════════════════════════════════════════════════════════════

export async function generateEnglishPDF(data: ReportData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const fullName = data.profile.student_name || 'Student';
      const name = fullName.trim().split(/\s+/)[0] || 'Student';
      const audience = data.audience || 'parent';

      const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 50, bottom: 60, left: 50, right: 50 },
        info: {
          Title: `Developmental Profile — ${fullName}`,
          Author: 'Holistic Assessment Tool — Bloom Tutoring',
          Subject: 'Developmental profile and teaching recommendations',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const L = 50;
      const W = doc.page.width - 100;
      const R = L + W;
      const BOTTOM = doc.page.height - 70;
      const dateStr = data.generatedAt.toLocaleDateString('en-AU', { year: 'numeric', month: 'long', day: 'numeric' });

      const footer = () => {
        const saved = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        doc.font('Helvetica').fontSize(7.5).fillColor(C.light)
          .text(`Developmental Profile  ·  ${fullName}  ·  ${dateStr}  ·  Bloom Tutoring`, L, doc.page.height - 36, { width: W, align: 'center', lineBreak: false });
        doc.page.margins.bottom = saved;
      };
      const newPage = () => { doc.addPage(); footer(); return 50; };
      const ensure = (y: number, need: number) => (y + need > BOTTOM ? newPage() : y);

      footer();
      let y = 50;

      // Header
      doc.font('Helvetica-Bold').fontSize(8).fillColor(C.navy)
        .text('BLOOM TUTORING', L, y, { width: W, align: 'right', lineBreak: false, characterSpacing: 2 });
      y += 22;
      doc.font('Helvetica-Bold').fontSize(22).fillColor(C.navy).text(`${name}'s Developmental Profile`, L, y, { width: W, lineBreak: false });
      y += 32;
      doc.font('Helvetica').fontSize(10).fillColor(C.muted)
        .text(`${fullName}  ·  ${dateStr}  ·  ${audience === 'teacher' ? 'Teacher edition' : 'Parent edition'}`, L, y, { width: W, lineBreak: false });
      y += 28;

      // Build content
      const ctx: Ctx = {
        mind: data.mindResults ?? [],
        oral: data.oralResults ?? [],
        academic: data.academicResults ?? [],
        learning: data.learningResults ?? [],
        all: [],
      };
      ctx.all = [...ctx.mind, ...ctx.oral, ...ctx.academic, ...ctx.learning];

      const rows: Array<[string, string]> = [
        ['Cognitive development', cognitiveObs(ctx)],
        ['Attention', attentionObs(ctx)],
        ['Language', languageObs(ctx)],
        ['Social development', socialObs(ctx)],
        ['Emotional development', emotionalObs(ctx)],
        ['Learning approaches', approachesObs(ctx)],
        ['Academic skills', academicObs(ctx)],
      ];

      // Table
      const c1 = 150;
      const c2 = W - c1;
      const pad = 9;

      const headerRow = (yy: number) => {
        doc.rect(L, yy, W, 26).fill(C.headBg);
        doc.font('Helvetica-Bold').fontSize(10).fillColor(C.navy)
          .text('Developmental area', L + pad, yy + 8, { width: c1 - pad, lineBreak: false })
          .text('Observations', L + c1 + pad, yy + 8, { width: c2 - 2 * pad, lineBreak: false });
        doc.moveTo(L, yy).lineTo(R, yy).lineWidth(0.75).strokeColor(C.line).stroke();
        return yy + 26;
      };

      y = headerRow(y);
      for (const [area, obs] of rows) {
        doc.font('Helvetica').fontSize(10);
        const h = Math.max(doc.heightOfString(obs, { width: c2 - 2 * pad, lineGap: 2 }), 14) + 2 * pad;
        if (y + h > BOTTOM) { y = headerRow(newPage()); }
        doc.font('Helvetica-Bold').fontSize(10).fillColor(C.ink).text(area, L + pad, y + pad, { width: c1 - 2 * pad });
        doc.font('Helvetica').fontSize(10).fillColor(obs === PENDING ? C.light : C.sub)
          .text(obs, L + c1 + pad, y + pad, { width: c2 - 2 * pad, lineGap: 2 });
        y += h;
        doc.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor(C.line).stroke();
      }
      // vertical lines are drawn per-page by simple outline of the first column divider
      y += 30;

      // Recommendations
      const recs = buildRecommendations(ctx, name, audience);
      y = ensure(y, 80);
      doc.font('Helvetica-Bold').fontSize(14).fillColor(C.navy).text(`Teaching Recommendations for ${name}`, L, y, { width: W, lineBreak: false });
      y += 28;

      for (const rec of recs) {
        doc.font('Helvetica').fontSize(10.5);
        const h = doc.heightOfString(rec, { width: W - 18, lineGap: 2 });
        y = ensure(y, h + 12);
        doc.circle(L + 4, y + 6, 2).fill(C.navy);
        doc.font('Helvetica').fontSize(10.5).fillColor(C.sub).text(rec, L + 18, y, { width: W - 18, lineGap: 2 });
        y += h + 10;
      }

      y += 10;
      const closing = audience === 'teacher'
        ? 'This profile shows how assessment results can be used to understand a child and plan teaching strategies based on individual strengths and needs.'
        : `This profile shows how ${name}'s assessment results can be used to understand their strengths and needs, and to plan support at home and in the classroom.`;
      y = ensure(y, 50);
      doc.font('Helvetica-Oblique').fontSize(9.5).fillColor(C.muted).text(closing, L, y, { width: W, lineGap: 2 });

      doc.end();
    } catch (error) {
      logger.error(error, 'generateEnglishPDF error:');
      reject(error);
    }
  });
}

/** Arabic generation removed — English PDF returned for backward compatibility. */
export async function generateArabicPDF(data: ReportData): Promise<Buffer> {
  return generateEnglishPDF(data);
}

/** Alias kept for backward compatibility (admin routes use this name). */
export const generateReportPDF = generateEnglishPDF;

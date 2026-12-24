// Sample pharmacy oral exams for the auto demo — four students, three questions each,
// answers of varying quality so the rubric scorer produces a spread of scores. Content is
// illustrative, not a real rubric; the professor's rubric replaces it in the pilot.
import type { SampleExam } from './autoScore';

const Q_WARFARIN = {
  question: 'What is the mechanism of action of warfarin?',
  criteria: [
    { id: 'mech', label: 'Inhibits vitamin K epoxide reductase', keywords: ['vitamin k epoxide reductase', 'vkorc', 'epoxide reductase'] },
    { id: 'factors', label: 'Reduces clotting factors II, VII, IX, X', keywords: ['clotting factor', 'factor ii', 'ix', 'prothrombin'] },
  ],
};
const Q_INTERACTION = {
  question: 'Name an important warfarin interaction and its risk.',
  criteria: [
    { id: 'agent', label: 'Names an interacting class (antibiotics / NSAIDs / amiodarone)', keywords: ['antibiotic', 'nsaid', 'amiodarone', 'aspirin'] },
    { id: 'risk', label: 'States the bleeding risk', keywords: ['bleeding', 'haemorrhage', 'hemorrhage', 'inr'] },
  ],
};
const Q_DIGOXIN = {
  question: 'What are signs of digoxin toxicity?',
  criteria: [
    { id: 'gi', label: 'GI upset (nausea / vomiting)', keywords: ['nausea', 'vomit'] },
    { id: 'visual', label: 'Visual disturbance (yellow-green halos)', keywords: ['visual', 'yellow', 'halo', 'colour', 'color'] },
    { id: 'cardiac', label: 'Arrhythmia', keywords: ['arrhythmia', 'bradycardia', 'heart block', 'ectopic'] },
  ],
};
const Q_COUNSEL = {
  question: 'What would you counsel a patient starting warfarin?',
  criteria: [
    { id: 'monitor', label: 'Regular INR monitoring', keywords: ['inr', 'monitor', 'blood test'] },
    { id: 'diet', label: 'Consistent vitamin K / diet', keywords: ['diet', 'vitamin k', 'green', 'leafy', 'consistent'] },
  ],
};

export const SAMPLE_EXAMS: SampleExam[] = [
  {
    id: 'auto-ada', student: 'Ada Okafor',
    questions: [
      { ...Q_WARFARIN, answer: 'Warfarin inhibits vitamin K epoxide reductase, so the liver makes fewer functional clotting factors like prothrombin.' },
      { ...Q_INTERACTION, answer: 'Many antibiotics potentiate it and raise the bleeding risk, pushing up the INR.' },
      { ...Q_DIGOXIN, answer: 'Nausea and vomiting, yellow-green visual halos, and arrhythmias such as heart block.' },
      { ...Q_COUNSEL, answer: "They'll need regular INR monitoring." },
    ],
  },
  {
    id: 'auto-ben', student: 'Ben Carter',
    questions: [
      { ...Q_WARFARIN, answer: 'It works on vitamin K epoxide reductase to thin the blood.' },
      { ...Q_INTERACTION, answer: 'NSAIDs increase the bleeding risk when combined.' },
      { ...Q_DIGOXIN, answer: 'The patient feels sick and may vomit.' },
      { ...Q_COUNSEL, answer: 'They should get blood tests to check their levels.' },
    ],
  },
  {
    id: 'auto-chen', student: 'Chen Li',
    questions: [
      { ...Q_WARFARIN, answer: 'It reduces clotting factors so blood clots less easily.' },
      { ...Q_INTERACTION, answer: 'It interacts with amiodarone and raises bleeding risk and the INR.' },
      { ...Q_DIGOXIN, answer: 'Nausea, vomiting, and visual changes like yellow vision; also arrhythmias.' },
      { ...Q_COUNSEL, answer: 'Monitor their INR regularly.' },
    ],
  },
  {
    id: 'auto-dara', student: 'Dara Nwosu',
    questions: [
      { ...Q_WARFARIN, answer: 'It is a blood thinner used to prevent clots.' },
      { ...Q_INTERACTION, answer: 'It interacts with some antibiotics and can cause bleeding.' },
      { ...Q_DIGOXIN, answer: 'The patient might feel unwell.' },
      { ...Q_COUNSEL, answer: 'Take it as prescribed.' },
    ],
  },
];

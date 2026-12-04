'use strict';
const crypto = require('node:crypto');
const rounds = ['Target', 'Therapeutic effect', 'Safety'];
const prompts = ['Which target or main site of action is correct?', 'Which therapeutic effect is correct?', 'Which adverse effect or safety consideration is relevant?'];
const reflections = ['Key concept 1', 'Key concept 2', 'Key concept 3', 'Remaining question', 'Implication for dental care'];
function shuffle(items) {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function createActivity({id, title, file, collection, duration, bank, reflections: promptsAfterSubmission}) {
  const roundSizes = rounds.map((_, i) => bank.filter(q => q.round === i).length);
  function newOrder() {
    return rounds.flatMap((_, r) => shuffle(bank.map((q, id) => ({id, round:q.round})).filter(q => q.round === r))
      .map(({id}) => ({id, options:shuffle(bank[id].options.map((_, i) => i))})));
  }
  function questions(a) {
    return a.order.map(({id, options}) => {
      const q = bank[id];
      return {id, drug:q.drug, round:q.round, prompt:q.prompt || prompts[q.round], level:q.level, options:options.map(i => ({id:i, text:q.options[i]}))};
    });
  }
  function grade(answers) {
    const byRound = [0, 0, 0], missed = [];
    bank.forEach((q, id) => {
      if (q.options[answers[id]] === q.answer) byRound[q.round]++;
      else missed.push(id);
    });
    const score = bank.length - missed.length;
    return {score, total:bank.length, percent:Math.round(100 * score / bank.length), passed:2 * score >= bank.length, byRound, missed};
  }
  function review(a) {
    return a.order.map(({id}) => {
      const q = bank[id];
      return {id, drug:q.drug, round:q.round, prompt:q.prompt || prompts[q.round], level:q.level, selected:q.options[a.answers[id]] ?? null, answer:q.answer, explanation:q.explanation};
    });
  }
  function validChoices(answers, flags) {
    return Array.isArray(answers) && answers.length === bank.length &&
      answers.every((v,i) => v === null || (Number.isInteger(v) && v >= 0 && v < bank[i].options.length)) &&
      Array.isArray(flags) && flags.length === bank.length && flags.every(v => typeof v === 'boolean');
  }
  return {id, title, file, collection, bank, rounds, reflections:promptsAfterSubmission, duration, roundSizes,
    newOrder, questions, grade, review, validChoices};
}
const dsl6 = createActivity({id:'dsl6', title:'DSL Activity 6', file:'pharmaquest-dsl6.html',
  collection:'birt_pharmaquest_dsl6_v1', duration:600000, bank:require('./dsl6.json'), reflections});
const antibiotic = createActivity({id:'antibiotic-challenge', title:'Antibiotic Challenge', file:'pharmaquest-antibiotic.html',
  collection:'birt_pharmaquest_antibiotic_v1', duration:900000, bank:require('./antibiotic-challenge.json'), reflections:[]});
module.exports = {dsl6, antibiotic};

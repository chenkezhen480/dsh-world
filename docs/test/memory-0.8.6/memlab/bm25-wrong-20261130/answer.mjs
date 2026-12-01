export function questionTurn(result) {
  return result.turns?.find(turn => turn.inputs.some(input => input.kind === 'user' && input.text.includes(result.question)));
}

export function answeredQuestion(result) {
  return result?.steps.includes('answered') && !result.extractError
    && (!result.error || result.error === 'No answer in the turn started by the question' && Boolean(questionTurn(result)));
}

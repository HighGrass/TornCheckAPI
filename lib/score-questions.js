// Perguntas sobre o Score. [pergunta, certa, errada, errada, porquê]. Sem contas.
// Os parâmetros seguem o src/score.js do bot: se mudar lá, atualizar aqui e no curso do userscript.
module.exports = [
  ['Two offers both score 80. Why can one still be the better buy for you?', 'Their points can come from different signals', 'A score of 80 always means the same offer', 'The newer one is always better', 'Open "Why this score": one may be strong on profit, the other on selling speed.'],
  ['You need your money back quickly. Which score parameter do you sort by?', 'Time to sell', 'Profit', 'Investment', 'It favours lots the market can clear in fewer days.'],
  ['You have very little cash and want the most return on each dollar. Sort by:', 'ROI', 'Net profit', 'Units', 'ROI compares the gain with the price you pay. Net profit favours big totals.'],
  ['You can only trade a few times a day and want the most dollars per trade. Sort by:', 'Net profit', 'ROI', 'Age', 'Net profit is the dollars left on the whole lot after the fee.'],
  ['A huge ROI comes with very low Time to sell points. What does it suggest?', 'The margin is there, but it may sit unsold', 'The offer is sure to sell today', 'The listing is fake', 'A margin is only profit once somebody buys.'],
  ['What does a high Gap contribution tell you?', 'The next seller is well above this price', 'Many sellers ask this same price', 'The price rose a lot this week', 'Gap is the room to resell before you meet the next listing.'],
  ['An offer gets almost no Walls points. What is the likely reason?', 'A lot of stock is piled near or below its price', 'Nobody else is selling the item', 'The lot has too few units', 'That stock competes with you and holds the price down.'],
  ['Age gives many points. What does that mean?', 'The listing was seen recently', 'The item has existed for a long time', 'The seller has an old account', 'A fresh listing is more likely to still be there.'],
  ['7d trend and Sales trend measure different things. Which is right?', '7d trend follows price, Sales trend follows units sold', '7d trend follows units, Sales trend follows price', 'Both follow the price', 'A rising price with falling sales deserves caution.'],
  ['Where do you see how many points each parameter gave an offer?', 'Details, "Why this score"', 'Sales, History', 'Settings, Alerts', 'The points add up to the score.'],
  ['You sort by a score parameter. What decides the order?', 'The points that parameter gave each offer', 'Only the total score', 'The item name', 'The total score still shows, but the list follows that parameter.'],
  ['An offer has no data for one parameter. What happens to its score?', 'That parameter is left out of the average', 'It counts as zero', 'The offer gets 100 on it', 'The other weights are rebalanced.'],
];

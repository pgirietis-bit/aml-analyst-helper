// English allow-list for payment descriptions (see maskText in lib/mask.ts).
// A description word is kept only if it is on an allow-list (this file, or another
// language file such as mask-allowlist-lt.ts), an AML keyword, a date, an amount, a
// product unit, or a token. Everything else becomes [REDACTED].
//
// Rules for this list: lowercase letters only, no names. Words that are also common
// first names or surnames are listed in EXCLUDED_AS_NAMES instead and must never be
// added here, except the few in KEEP_DESPITE_NAME. Plurals ending in -s / -es / -ies
// are matched automatically from the singular, but never when the plural is in
// EXCLUDED_AS_NAMES ("james" is not allowed although "jam" is). Tests check all of this
// against the top 1,000 US first names and surnames in lib/__tests__/fixtures.

import { deepFreeze } from "./deep-freeze";

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/**
 * Words deliberately left out of every allow-list because they are also used as first
 * names or surnames, including name-like plurals of allowed words ("james", "wells").
 * In a description they are [REDACTED].
 */
export const EXCLUDED_AS_NAMES: readonly string[] = deepFreeze(words(`
  will mark bill may june april august grace hope faith joy rose lily ivy daisy holly heather iris
  jade amber ruby pearl crystal olive dawn eve sky summer autumn sunny rocky dale glen guy art ray
  dean drew frank jack jim lee miles nick rob sandy victor bob pat sue ben max sam chip bud buck dot
  hazel robin wren sage rowan ash angel chance chase penny sterling earl duke prince major grant wade
  reed ford ward west pierce price page lane long love rich king young white black brown green gray
  grey wood hill bell stone golden baker cook smith miller taylor fisher mason porter cooper parker
  walker turner carter hunter marshal marshall bishop knight shepherd butler fox wolf swan lamb bush
  banks hall field forest brook river storm star patience constance prudence honor mercy charity
  felicity harmony melody destiny trinity serenity liberty justice candy cherry georgia jordan chad
  florence victoria paris carol christian august
  hunt carpenter sharp farmer wise hood clay frost crane bean church rush jan rice gross bond
  james frances morales wells burns powers parks waters combs bridges gates meadows gaines sellers
  walls
`));

/**
 * Words that are also common surnames but are kept on the allow-list: they are useful in
 * payment descriptions, and a lone surname without a first name is weak identification.
 */
export const KEEP_DESPITE_NAME: readonly string[] = deepFreeze(words(`
  person case house good day small little short cross park branch ball glass wall weeks flowers
`));

/** Common English words. */
const GENERAL = words(`
  a about above across after afterwards again against ago ahead all almost alone along already also
  although always am among amongst an and another any anybody anyone anything anyway anywhere are
  around as at away back be became because become becomes been before beforehand behind being below
  beside besides between beyond both but by can cannot could did do does doing done down due during
  each either else elsewhere enough even ever every everybody everyone everything everywhere except
  few first for former formerly from further furthermore had has have having he hence her here
  hereby herein hers herself him himself his how however i if in indeed instead into is it its
  itself just last latter least less let like likely many me meanwhile might mine more moreover most
  mostly much must my myself namely near nearly neither never nevertheless next no nobody none noone
  nor not nothing now nowhere of off often on once one only onto or other others otherwise our ours
  ourselves out over own per perhaps please quite rather re really same several shall she should
  since so some somebody someone something sometime sometimes somewhere soon still such than that
  the their theirs them themselves then thence there thereafter thereby therefore therein these they
  this those though through throughout thru thus to together too toward towards under unless until
  up upon us very via was we well were what whatever when whenever where whereas wherever whether
  which while who whoever whole whom whose why with within without would yet you your yours yourself
  yourselves yes ok okay thanks thank thx pls hi hello dear regards kind etc eg ie vs approx incl excl
  ref nr num no number nos tel mob fax
`);

const VERBS = words(`
  accept accepted accepting access account accounted add added adding adjust adjusted administer
  advance advanced advise agree agreed allocate allocated allow allowed apply applied appoint approve
  approved arrange arranged ask asked assign assigned assist attach attached authorise authorised
  authorize authorized avoid bank banked be become begin began begun believe belong benefit block
  blocked book booked borrow borrowed bought bring brought build built buy buying calculate
  calculated call called cancel cancelled canceled cancelling cannot carry carried cash cashed change
  changed charge charged check checked choose chose claim claimed clean cleaned clear cleared close
  closed collect collected come came compensate compensated complete completed confirm confirmed
  connect connected consider consult consulted contact continue contribute contributed convert
  converted copy correct corrected cost cover covered create created credit credited cut deduct
  deducted defer deferred deliver delivered deposit deposited describe design designed develop
  developed did die direct disburse disbursed discount discounted dispute disputed distribute
  divide do donate donated done draw drawn drink drive driven drove earn earned eat edit
  enable end ended enrol enrolled enroll enrolled enter entered estimate exchange exchanged exclude
  excluded execute executed expect expire expired explain export exported extend extended fail
  failed feed fill filled finance financed find finish finished fix fixed follow forward forwarded
  found fund funded gave get gift give given go going gone got grow guarantee guaranteed handle
  happen have help helped hire hired hold hosting import imported improve include included increase
  increased inform insure insured install installed invest invested invoice invoiced issue issued
  join keep kept know known lease leased leave lend lent licence licensed license live load loaded
  lodge look lose lost make made manage managed match matched meet merge met mind miss missed move
  moved need needed note noted notify obtain obtained occur offer offered open opened operate order
  ordered owe owed own owned pack packed paid park pass passed pay payed paying perform place placed
  plan planned post posted prepare prepaid prepay present print process processed produce produced
  provide provided purchase purchased put raise raised reach read receive received reduce reduced
  refer referred refund refunded register registered reimburse reimbursed reject rejected relate
  release released remain remind remit remitted remove removed renew renewed rent rented repaid
  repair repaired repay repaying replace replaced reply report reported request requested require
  reserve reserved reset resolve resolved return returned reverse reversed review revoke run said
  save saved say scan schedule scheduled see seen sell send sending sent serve served set settle
  settled share shared ship shipped shop show sign signed sold spend spent split start started stay
  stop stopped store stored submit submitted subscribe subscribed supply supplied support supported
  suspend suspended switch take taken tax taxed tell top topped took track trade traded train
  transfer transferred travel treat try turn understand unlock update updated upgrade use used
  validate verify verified view visit wait want wanted wash withdraw withdrawn withdrew work worked
  write written wrote
`);

const NOUNS = words(`
  ability access accident accommodation accountant activity address adjustment administration
  admission adult advance advert advertising advice agency agent aid air airline airport allowance
  amount animal annual answer apartment app appliance application appointment area arrangement
  arrival article asset assistance association attempt auction audit authority auto automobile
  baby bag balance bank banking bar base basket bath battery beauty bed beer benefit bet beverage
  bicycle bike bin birthday blanket board boat body bonus book booking boot bottle box branch
  bread breakfast bridge broker budget building bundle bus business butter button cab cable cafe
  cake camera camp campaign candle cap capital car card care cargo carpet case catering cause centre
  center certificate chair chairman charge cheque check chemist child childcare children
  cinema circle city claim class cleaning client clinic clothes clothing club coach coat code
  coffee coin college colour color commission committee community company compensation competition
  computer concert condition conference connection construction consultancy consultant consulting
  consumer contact container contract contractor contribution cooking copy corporate cost costume
  council counter country coupon course court cover craft credit crew cup currency customer customs
  cycle damage data date day deal debit debt decoration delivery dentist department deposit design
  desk detail device diesel difference dinner director discount dish distribution doctor document
  dog donation door drawing dress drink driver drug duty education egg electricity electronics email
  employee employer energy engine entry equipment estate euro event exam exchange expense expenses
  experience expert export fabric facility factory family fare farm fashion fee festival file film
  finance fine fish fitness flat flight floor flower fluid food football fork form fragrance freight
  fridge friend fruit fuel fund funding furniture game garage garden gas gasoline gate gear gift glass
  glasses goods government group guest guide gym hair half hand hardware health heating help
  holiday home hospital host hostel hosting hotel hour house household housing ice import income
  industry information installation instalment installment insurance interest internet inventory
  investment invoice item jacket jewellery jewelry job journal juice key kid kids kit kitchen label
  labour labor lamp land language laptop laundry law lawyer leasing lease lesson letter level library
  licence license life light limit line link liquor list loan lock lodging logistics lot lottery
  lunch machine magazine maintenance management manager market marketing material meal meat medical
  medication medicine meeting member membership menu message meter milk mobile model money month
  mortgage motor movie museum music network news newspaper night note notice nurse nursery office oil
  online operator order organisation organization outfit owner package packaging paint pair pants
  paper parcel parent parking part partner party pass passport patient payment payout payroll pen
  pension people person pet petrol pharmacy phone photo piece pizza place plan plant plastic plate
  platform plumbing pocket point policy pool portion post postage pound power premium present
  prescription press product production profit program programme project property protection
  provider pub purchase quantity question rate receipt reception record recovery registration
  reimbursement relative remittance rent rental repair report request reservation resort restaurant
  result retail retailer return revenue reward ride ring road room round rule salary sale salon
  sample saving savings scheme school screen season seat security seller seminar service session
  settlement share shipment shipping shirt shoe shop shopping side sign site size ski snack software
  sport stamp staff stand station stationery status stock storage store student studio study
  subscription subsidy success sum supermarket supplier supply support surgery system table tablet
  tariff task tax taxi tea teacher team telephone television term test text therapy thing ticket time
  tip tire tobacco toll tool tour tourism toy trade trading traffic training transaction transfer
  transport transportation travel treatment trip truck trust tuition tv type tyre uniform unit
  university upgrade usage user utility vacation value van vehicle vendor venue version veterinary
  vet video visa visit voucher wage wages wallet warehouse warranty washing waste watch water web
  website wedding week weekend wine work worker workshop world year
`);

const ADJECTIVES = words(`
  able active actual additional advance agreed annual another applicable approved automatic
  available average bad basic big blue bonus brief broken business busy cheap clean clear closed
  commercial common complete correct current daily damaged dark due early easy electric electronic
  empty equal extra failed fair false fast final financial fixed foreign former free fresh full
  general giant global gold good half hard heavy high home hot important incoming initial
  insufficient internal international invalid key large late legal light local low main manual
  medical medium minimum missing monthly mutual national net new normal official old online open
  ordinary original other outgoing outstanding overdue paid partial past pending personal physical
  plain possible previous primary private professional public quarterly quick ready real recent
  recurring red regular related remaining remote rental retail safe same second secure separate
  short simple single small social special standard successful total true unpaid unknown urgent
  usual valid various weekly wholesale wrong yearly
`);

/** Payment and banking terms. */
const PAYMENTS = words(`
  accrual accrued acquiring adjustment advance aml apr arrears atm authorisation authorization autopay
  bacs backup bal balance bankcard beneficiary bic billing blik bnpl cardholder cashback cashier
  chargeback chq clearing collateral commission compliance contactless conversion correspondent
  counterparty creditor crossborder custody debtor default deposit direct disbursement dividend
  ecommerce emoney epayment escrow eur exchange expenditure fintech forex fx gateway giro iban
  inbound incoming instant interbank kyc ledger lending liability liquidity merchant microloan
  multicurrency netting nfc outbound outgoing overdraft overpayment payee payer paypal payslip
  pending pin pos prepayment principal proceeds psp receivable recipient reconciliation refinancing
  remitter repayment reversal sct sdd sepa sender settlement standing statement sweep swift terminal
  topup transferwise underpayment wire withdrawal yield
`);

/** Goods and products often named in descriptions, including pharma terms. */
const PRODUCTS = words(`
  accessories acetate antibiotic apparel bakery beverages blister book bottle bundle capsule capsules
  cartridge cartridges cigarette cigarettes cosmetics cream cypionate decanoate dose dosage drops
  enanthate gel groceries grocery hardware hormone injection inhaler kit lotion medication
  merchandise ointment oral peptide perfume pill pills powder propionate protein sachet serum
  shampoo spare spray supplement supplements syringe tab tablet tablets vial vials vitamin vitamins
  vape electronics gadget phone charger cable headphones smartphone console games furniture tyres
  pcs pc qty pce
`);

/** Time words. Months that are also first names (May, June, April, August) are excluded. */
const TIME = words(`
  january february march july september october november december feb mar apr jul sep sept oct
  nov dec monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun today
  tomorrow yesterday daily weekly monthly yearly annually quarter quarterly week weekend month
  year day days hour minute second morning evening night period term deadline
`);

/** Numbers written as words. */
const NUMBERS = words(`
  zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen
  sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred
  thousand million billion half third quarter double triple single first second third fourth fifth
`);

/** Currency codes and names. */
const CURRENCIES = words(`
  eur usd gbp chf pln sek nok dkk czk huf ron bgn isk try rub uah byn kzt gel aed sar cny jpy hkd sgd
  aud cad inr brl mxn zar ils krw thb usdt btc eth euro euros dollar dollars pound pounds franc
  francs zloty krona krone forint lei leu ruble rouble hryvnia yen yuan rupee cent cents
`);

/** More everyday words: household, work, health, travel and online life. */
const EVERYDAY = words(`
  absence academy acceptance accessory accountancy acid act action actor adapter addition admin
  adoption adventure advertisement aerobics afternoon age agenda agreement agriculture aircraft alarm
  album alcohol allergy alternative aluminium ambulance amenity amusement analysis anniversary
  antique apparatus appeal appetite apple appraisal approval apron aquarium arcade architect archive
  arena argument armchair arrow artwork assembly assessment assignment assistant assurance athlete
  atmosphere attendance attention attorney attraction auditor author availability avenue award
  backpack bacon badge baggage bakery balcony ball ballet balloon banana band bandage banner bargain
  barrel barrier basement basketball batch bathroom beach bear beef belt bench bid billboard
  binder biology biscuit blade blender blind block blog blood blouse boarding boiler bolt bone
  bookcase bookkeeping bookshop bottom bouquet bowl bracelet brake brand breakage breakdown brick
  broadband brochure broom brother brush bucket buffet bug builder bulb bulletin bureau burger cabin
  cabinet cafeteria calendar campsite canteen canvas capacity captain caravan carbon career
  carriage carrier carton cartoon cashmere casino castle catalogue catalog category cattle ceiling
  cellar cement cereal ceremony chain chalk champagne champion channel chapter chart charter cheese
  chef chemical chemistry chicken chimney chocolate choice cigar citizen civil claimant classroom
  clerk climate clock closet cloth cloud coal coast cocktail coconut collection collector column
  comb comedy comfort comic command comment commerce commodity communication compact companion
  comparison complaint component concrete condominium conditioner confirmation consent conservation
  consulate consumption contest context control convenience cooker cookie cooler copper copyright
  cord corner correction cosmetic cottage cotton couch counselling counseling courier cousin cow
  crash creation creature crop cross crowd cruise cucumber cuisine culture cupboard curtain
  cushion custom cutlery dairy dance daughter dealer debate decade decision deck decor defence
  defense degree delay deli demand demo dental deodorant departure deputy description desert
  dessert destination detergent development diagnosis diamond diary dictionary diet dining diploma
  disc discussion disease display distance district dock documentary domain donor dormitory dough
  download draft drain drawer dressing driveway dryer dvd ear earring economy edition editor effect
  effort elevator embassy emergency employment encyclopedia engineer engineering entertainment
  entrance envelope environment episode equity error essay evaluation evening examination example
  exhibition exit expansion expedition explanation exterior extension eye face facial factor faculty
  failure fan father fault favour favor feature federation feedback fence ferry fertiliser
  fertilizer fiction figure filling filter finger fire firewood firm fitting flag flame flavour
  flavor fleet flooring flour flu folder font foot footwear forecast format formula foundation
  fountain fraction fragment frame franchise freezer frequency fryer funeral fur gallery gaming
  gap garbage garment gasket generator glove glue goal golf grade graduation grain grandfather
  grandmother grape graphic grass gravel grill ground guard guitar gutter habit haircut hairdresser
  ham hammer handbag harbour harbor hat headquarters hearing heart heater helmet herb highway hint
  hobby hockey holder hook horse hose hospitality hostess humidity husband hygiene icon idea
  identity illness image incident indicator infant infrastructure ingredient injury ink inn
  inspection installer instance institute instruction instrument intern interior interview
  introduction investor invitation iron island jam jar jeans jet joint joke journalist judge jug
  junior keyboard kindergarten kiosk knife knowledge lab laboratory ladder lake landlord landscaping
  launch lawn layer lead leader leaflet league leather lecture leg lemon lens lifestyle lift lighting
  lime liner lingerie lipstick liquid literature litre liter living lobby locker logo lounge luggage
  lumber luxury magnet mail mailbox makeup mall manicure manufacturer marble margin marriage mask
  massage mat mathematics mattress meadow measure mechanic media mediation meditation memory mentor
  metal method microwave midnight mileage military mineral minister mirror mission mixer mobility
  moment monitor monument mood mop mother motorbike motorcycle mountain mouse moving mug muscle
  mushroom musician nail napkin nanny nature neck necklace needle neighbour neighbor nephew newsletter
  niece noodle nose notebook novel nut nutrition object occasion ocean officer onion opera operation
  opinion opportunity optician option orange orchestra organ origin outlet oven overtime pad painter
  painting palace pan panel paperwork parade paragraph passenger pasta pastry patch path pavement
  peak pear pedal penalty pencil percentage performance pepper personnel photographer physician
  physiotherapy piano picnic picture pie pillow pilot pipe pitch plaster plug plumber poem pole police
  polish pond popcorn porch portal poster pot potato pottery poultry practice prayer preparation
  presentation preview printer printing prison prize procedure profession professor profile progress
  promotion proposal provision publication publisher pump puzzle quality queue quiz rack radiator
  radio rail railway rain raincoat ranch range razor receiver recipe recording recycling referee
  refrigerator region rehearsal relationship relief religion removal renovation replacement
  representative republic research resident resource response restoration retirement robe rock
  roof rope route router rubber rug salad salmon salt sandwich satellite sauce sausage scale scanner
  scarf science scissors scooter score screw script sculpture sea seafood secretary sector seed
  semester sequence series server setting sewing shade shed sheet shelf shelter shift shorts shower
  sink sister skate skin skirt sleeve slipper soap sock sofa soil solar soldier solution son song
  soup source space speaker specialist spice spoon sponsor spring square stadium stage stair
  staircase stall statue steak steel step stereo sticker stomach stool stove strategy straw stream
  street strength string structure stuff style subject suburb sugar suit suitcase suite sunglasses
  surface surgeon survey sweater swimming symbol syrup tailor tank tap tape target taste teaching
  technician technology teeth temple tenant tennis tent terrace textile theatre theater theme
  therapist thread throat tile timber tissue toast toilet tomato tongue toothbrush toothpaste topic
  torch tournament towel tower town tractor trailer translation translator transmission trash tray
  tree trend trial trolley trophy trousers trunk tube tutor twin umbrella uncle underwear upholstery
  vacuum valley valve vegetable vest victim village vinegar violin volume volunteer voyage waiter wall
  wardrobe warmth washer weather wheel wife window windscreen wing winner wire witness woman wool
  wrap yard yoga yoghurt yogurt zone zoo
`);

/** More adjectives and verbs used in descriptions. */
const MORE = words(`
  abroad accurate affordable alive amazing ancient angry anonymous anxious apparent appropriate
  approximate attractive authentic aware awful beautiful beneficial blank bold boring brave bright
  brilliant broad calm capable careful casual cautious central certain cheerful chief classic clever
  close cold comfortable competent complex concerned confident confidential constant convenient cool
  crazy creative critical crucial curious cute damp dangerous dead deep definite delicious dependent
  desperate detailed different difficult digital dirty distant domestic double dry dull eager
  eastern economic educational effective efficient elderly elegant eligible emotional endless entire
  environmental essential eternal ethical exact excellent exceptional excessive exciting exclusive
  existing expensive experienced external extreme familiar famous fancy fantastic fat favourite
  favorite fine flexible fluent foolish formal fortunate frequent friendly frozen fun funny generous
  gentle genuine glad grateful great guilty handy happy harmful healthy helpful hidden historic holy
  honest hourly huge hungry ideal identical ill illegal immediate independent indirect individual
  industrial inner innocent instant intelligent intense interesting kind lazy lean little lively
  lonely loose loud loyal lucky magnetic mature maximum mental mere mild minor mixed mobile moderate
  modern moral narrow native natural neat necessary negative nervous neutral nice noisy northern
  numerous obvious odd operational opposite optional organic outer overall overseas painful pale
  particular passive patient peaceful perfect permanent pleasant polite poor popular portable
  positive powerful practical precious precise pregnant pretty prior productive profitable proper
  proud pure rare raw reasonable regional reliable relevant religious remarkable repeated responsible
  rough royal rural sad scared secondary senior sensitive serious severe shallow shiny sick
  significant silent silly similar sincere skilled slight slow smart smooth soft solid sorry southern
  spare specific spicy stable steady sticky strange strict stupid substantial sudden sufficient
  suitable super superb sure surprised suspicious sweet tall technical temporary terrible thick thin
  tidy tiny tired top tough traditional tropical typical ugly ultimate unable uncomfortable unique
  unlikely unusual upper upset urban useful useless vacant vague valuable vast visible visual vital
  warm weak wealthy weird western wet wide wild wonderful wooden worried worth yellow
  achieve acquire adapt admire admit adopt advertise afford aim alter amend analyse analyze announce
  annoy appear appreciate approach argue arise arrive attend attract bake bargain beat beg behave
  bend bet bind bite blame blow boil bother bounce break breathe burn bury carve catch cause
  celebrate chat cheat chew clap climb collapse combine commit communicate compare compete complain
  compose concentrate conclude conduct consist construct consume contain convince cope count crawl
  cry cure cycle deal decide declare decline decorate defend define delete deny depend deserve
  destroy detect determine differ dig dine disappear discover discuss dislike dive divorce drag dream
  dress drop educate elect emerge employ encourage engage enjoy ensure entertain escape establish
  evaluate examine exceed exist expand explore express fall fasten fear feel fetch fight fit flash
  float flow fly fold forget forgive form freeze frighten gain gather generate glance grab greet
  grind guess hang hate hear heat hide hit hug hurry hurt identify ignore illustrate imagine
  impress indicate influence inspect inspire instruct intend interrupt introduce invent invite jump
  kick kill kiss knit knock label laugh lay learn lie lift listen lower maintain marry melt mention
  mix modify motivate multiply negotiate nod observe occupy organise organize overcome participate
  perceive persuade pick play point pour practise pray predict prefer preserve press pretend prevent
  promise promote protect prove publish pull punch push qualify quit race realise realize recall
  recognise recognize recommend recover recruit recycle reflect refuse regret relax rely remember
  repeat represent rescue resign resist respond rest restore retire reveal ride ring rise rub ruin
  satisfy scare scratch scream search seek seem select separate shake shape shine shoot shout
  shut sing sit sleep slide slip smell smile smoke solve sort speak specify spell spill spin spoil
  spread squeeze stare steal stick sting stir strike struggle succeed suffer suggest surround survive
  swallow swear sweep swim swing talk teach tear tease think throw tie touch translate trust undo
  unite unpack urge vary vote walk wander warn weigh welcome win wish wonder worry yell
`);

/** Common English allow-list (lowercase, unique). */
export const ALLOWLIST_EN: readonly string[] = deepFreeze([
  ...new Set([
    ...GENERAL, ...VERBS, ...NOUNS, ...ADJECTIVES, ...PAYMENTS, ...PRODUCTS,
    ...TIME, ...NUMBERS, ...CURRENCIES, ...EVERYDAY, ...MORE,
  ]),
]);

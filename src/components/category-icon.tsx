import {
  Armchair, Award, BadgePercent, Banknote, Bike, BriefcaseBusiness, CarFront, ChartNoAxesCombined,
  CircleDollarSign, CodeXml, Coins, Dumbbell, Film, Fuel, Gift, GraduationCap, HandCoins,
  Heart, HeartHandshake, HeartPulse, House, Landmark, Laptop, ListTodo, Paintbrush, Plane, PlugZap, ReceiptText,
  RefreshCcw, Repeat2, ShoppingBag, ShoppingBasket, Shirt, Sparkles, Store, Tag, TrainFront, UserRound,
  UtensilsCrossed, WalletCards, Wifi, Wine, type LucideIcon
} from 'lucide-react';

const icons = new Map<string,LucideIcon>([
  ['auto',CarFront], ['awards',Award], ['beauty',Sparkles], ['bills',ReceiptText],
  ['business: detailing',Paintbrush], ['clothing',Shirt], ['collectibles',WalletCards],
  ['debt',HandCoins], ['development',CodeXml], ['dining',UtensilsCrossed], ['dividends',Coins],
  ['education',GraduationCap], ['electronics',Laptop], ['entertainment',Film], ['fees',BadgePercent],
  ['fuel',Fuel], ['gifts',Gift], ['grants',HeartHandshake], ['groceries',ShoppingBasket],
  ['health',HeartPulse], ['household',Armchair], ['housing',House], ['internet & mobile',Wifi],
  ['investments',ChartNoAxesCombined], ['loan payments',Banknote], ['moto',Bike], ['personal',UserRound],
  ['projects',ListTodo], ['refunds',RefreshCcw], ['salary',CircleDollarSign], ['sale',Store],
  ['shopping',ShoppingBag], ['sport',Dumbbell], ['subscriptions',Repeat2], ['tax',Landmark],
  ['transport',TrainFront], ['travel',Plane], ['utilities',PlugZap], ['wedding',Heart],
  ['wine',Wine], ['work',BriefcaseBusiness]
]);

export function CategoryIcon({category}:{category:string}){
  const Icon=icons.get(category.trim().toLowerCase())??Tag;
  return <Icon className="category-icon" size={16} aria-hidden="true" focusable="false"/>;
}

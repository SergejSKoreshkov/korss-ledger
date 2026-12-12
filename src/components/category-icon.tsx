import {
  Armchair, Award, BadgePercent, Banknote, Bike, BriefcaseBusiness, CarFront, ChartNoAxesCombined,
  CircleDollarSign, CodeXml, Coins, Dumbbell, Film, Fuel, Gift, GraduationCap, HandCoins,
  Heart, HeartHandshake, HeartPulse, House, Landmark, Laptop, ListTodo, Paintbrush, Plane, PlugZap, ReceiptText,
  RefreshCcw, Repeat2, ShoppingBag, ShoppingBasket, Shirt, Sparkles, Store, Tag, TrainFront, UserRound,
  UtensilsCrossed, WalletCards, Wifi, Wine, type LucideIcon
} from 'lucide-react';

const icons = Object.fromEntries<LucideIcon>([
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

const categoryColors: Record<string, string> = {
  groceries:'teal', dining:'plum', transport:'blue', shopping:'violet',
  auto:'blue', fuel:'blue', moto:'blue', travel:'blue', electronics:'blue',
  health:'teal', sport:'teal', housing:'teal', utilities:'teal', household:'teal',
  beauty:'plum', gifts:'plum', entertainment:'plum', wine:'plum',
  subscriptions:'violet', collectibles:'violet', clothing:'violet', education:'violet'
};
const categoricalColors = ['teal','plum','blue','violet'];

export function categoryColor(category: string) {
  const name=category.trim().toLowerCase();
  if (!name || name==='other' || name==='uncategorized') return undefined;
  const index=[...name].reduce((hash,char)=>(hash*31+char.codePointAt(0)!)>>>0,0);
  return Object.hasOwn(categoryColors,name)?categoryColors[name]:categoricalColors[index%categoricalColors.length];
}

export function CategoryIcon({category}:{category:string}){
  const name=category.trim().toLowerCase();
  const Icon=Object.hasOwn(icons,name)?icons[name]:Tag;
  return <Icon className="category-icon" data-category-color={categoryColor(category)} size={16} aria-hidden="true" focusable="false"/>;
}

import character from '../assets/equipment/ai-phd.png';
import laptop from '../assets/equipment/macbook-m2.png';
import phone from '../assets/equipment/iphone15plus.png';
import headphones from '../assets/equipment/edifier-headphones.png';
import backpack from '../assets/equipment/nasa-gray-backpack.png';
import blanket from '../assets/equipment/orange-blanket.png';

const assets: Record<string, string> = { 'ai-phd': character, 'macbook-m2': laptop, iphone15plus: phone, 'edifier-headphones': headphones, 'nasa-gray-backpack': backpack, 'orange-blanket': blanket };
export const loadoutAsset = (name: string): string => assets[name] ?? '';

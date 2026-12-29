import { REST } from '@/utils/wordMap';

const COLORS = ['#5b9dff', '#35c08f', '#ff7fa8', '#eba63c', '#a78bfa', '#38bdd0'];
/** The same for a topic in the canvas and over time. What belongs to no topic is grey. */
export const colorOf = (name: string, topic: number): string => (name === REST ? '#9a9aa2' : COLORS[topic % COLORS.length]);

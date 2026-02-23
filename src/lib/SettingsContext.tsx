"use client";
import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';

interface SettingsContextType {
    useFourColorDeck: boolean;
    setUseFourColorDeck: (val: boolean) => void;
    showBigBlinds: boolean;
    setShowBigBlinds: (val: boolean) => void;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

export function SettingsProvider({ children }: { children: ReactNode }) {
    const [useFourColorDeck, setUseFourColorDeck] = useState(false);
    const [showBigBlinds, setShowBigBlinds] = useState(false);

    // Initialize from localStorage if available
    useEffect(() => {
        const saved4Color = localStorage.getItem('useFourColorDeck');
        const savedBB = localStorage.getItem('showBigBlinds');

        if (saved4Color !== null) setUseFourColorDeck(saved4Color === 'true');
        if (savedBB !== null) setShowBigBlinds(savedBB === 'true');
    }, []);

    // Save to localStorage when changed
    useEffect(() => {
        localStorage.setItem('useFourColorDeck', String(useFourColorDeck));
    }, [useFourColorDeck]);

    useEffect(() => {
        localStorage.setItem('showBigBlinds', String(showBigBlinds));
    }, [showBigBlinds]);

    return (
        <SettingsContext.Provider value={{ useFourColorDeck, setUseFourColorDeck, showBigBlinds, setShowBigBlinds }}>
            {children}
        </SettingsContext.Provider>
    );
}

export function useSettings() {
    const context = useContext(SettingsContext);
    if (context === undefined) {
        throw new Error('useSettings must be used within a SettingsProvider');
    }
    return context;
}

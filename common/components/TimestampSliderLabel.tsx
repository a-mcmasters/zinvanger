import React from 'react';
import Tooltip from '@project/common/components/Tooltip';

interface ValueLabelComponentProps {
    children: React.ReactElement;
    open: boolean;
    value: number;
}

export default function TimestampSliderLabel({ children, open, value }: ValueLabelComponentProps) {
    return (
        <Tooltip open={open} enterTouchDelay={0} placement="top" title={value}>
            {children}
        </Tooltip>
    );
}

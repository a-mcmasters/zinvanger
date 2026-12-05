import React, { useId } from 'react';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import MuiTextField from '@mui/material/TextField';
import type { TextFieldProps } from '@mui/material/TextField';

const SettingsTextField: React.FC<TextFieldProps> = ({ label, ...rest }) => {
    const generatedId = useId();
    const id = rest.id ?? generatedId;
    return (
        <FormControl fullWidth>
            <FormLabel htmlFor={id}>{label}</FormLabel>
            <MuiTextField {...rest} id={id} />
        </FormControl>
    );
};

export default SettingsTextField;
